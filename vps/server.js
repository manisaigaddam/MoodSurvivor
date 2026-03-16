/**
 * MoodSurvivor — Main game server.
 *
 * Runs on the VPS and connects four pieces:
 *   1. ESP32 sensor input over WireGuard
 *   2. Amazon Nova strategy calls through Bedrock
 *   3. The local Grid Survivor game loop
 *   4. Optional on-chain betting resolution
 */

require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { ethers } = require('ethers');
const { GridSurvivorEngine } = require('./game-engine');
const { AgentPlayer } = require('./agent-player');

// ── Config ────────────────────────────────────────────────────
const PORT = parseInt(process.env.PORT || '3000');
const ESP32_URL = process.env.ESP32_URL || 'http://10.0.0.2';
const RPC_URL = process.env.RPC_URL || 'https://testnet-rpc.monad.xyz';
const CHAIN_ID = parseInt(process.env.CHAIN_ID || '10143');
const BETTING_CONTRACT = process.env.BETTING_CONTRACT || '';
const OPERATOR_KEY = process.env.OPERATOR_PRIVATE_KEY || '';
const THRESHOLD = parseInt(process.env.GAME_THRESHOLD || '30');
const ROUND_INTERVAL = parseInt(process.env.GAME_ROUND_INTERVAL_MS || '3000');
const AWS_REGION = process.env.AWS_REGION || 'us-east-1';
const BEDROCK_MODEL_ID = process.env.BEDROCK_MODEL_ID || 'us.amazon.nova-lite-v1:0';
const NOVA_ENABLED = ['1', 'true', 'yes', 'on'].includes((process.env.NOVA_ENABLED || 'false').toLowerCase());
const BETTING_DURATION = 30000;  // 30 seconds for betting
const NEXT_GAME_DELAY = 20000;  // 20 seconds between games

// ── Contract ABI ──────────────────────────────────────────────
// Try loading from compiled Hardhat artifact, fallback to inline ABI.
// After: cd contracts && npx hardhat compile && npx hardhat run scripts/deploy.js
// The deploy script auto-copies ABI to vps/MoodSurvivorBetting.json
let CONTRACT_ABI;
try {
  const abiPath = path.join(__dirname, 'MoodSurvivorBetting.json');
  CONTRACT_ABI = JSON.parse(fs.readFileSync(abiPath, 'utf-8'));
  console.log('✓ Loaded ABI from MoodSurvivorBetting.json');
} catch {
  // Fallback: minimal human-readable ABI (enough for operator calls)
  CONTRACT_ABI = [
    // Operator write functions
    'function openGame(bytes32 gameId, uint256 threshold) external',
    'function closeGame(bytes32 gameId) external',
    'function resolveGame(bytes32 gameId, uint256 actualScore) external',
    'function cancelGame(bytes32 gameId) external',
    'function claimFor(address bettor, bytes32 gameId) external',
    // Read functions
    'function getGame(bytes32 gameId) external view returns (uint8 status, uint256 threshold, bool result, uint256 actualScore, uint256 overPool, uint256 underPool)',
    'function getClaimable(bytes32 gameId, address bettor) external view returns (uint256)',
    'function getOverBettors(bytes32 gameId) external view returns (address[])',
    'function getUnderBettors(bytes32 gameId) external view returns (address[])',
    'function getMyBets(bytes32 gameId, address bettor) external view returns (uint256 myOverBet, uint256 myUnderBet)',
    // User write functions (for ABI export to UI)
    'function placeBet(bytes32 gameId, bool isOver) external payable',
    'function claim(bytes32 gameId) external',
  ];
  console.log('⚠️  Using inline ABI (no MoodSurvivorBetting.json found)');
}

// ── Setup Express + Socket.IO ─────────────────────────────────
const app = express();
app.use(cors());
app.use(express.json());

// Serve the React UI build when it exists. Otherwise the VPS still runs APIs.
const reactBuildPath = path.join(__dirname, '..', 'ui-react', 'dist');
const useReactBuild = fs.existsSync(reactBuildPath);
if (useReactBuild) {
  app.use(express.static(reactBuildPath));
  console.log('✓ Serving React UI from ui-react/dist');
} else {
  console.log('⚠️  ui-react/dist not found — backend only mode');
}

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
});

// ── State ─────────────────────────────────────────────────────
let gameEngine = null;
let agent = null;
let gameInterval = null;
let currentGameId = null;
let currentGameIdBytes = null;  // keccak256 hash used on-chain
let gamePhase = 'idle';         // idle → betting → playing → finished
let roundInProgress = false;
let provider = null;
let operatorWallet = null;
let contract = null;
let bettingData = { overPool: '0', underPool: '0', threshold: THRESHOLD, bettorCount: 0 };
let gameHistory = [];           // Last 10 game results
let matchNumber = 0;

// ── Initialize blockchain connection ──────────────────────────
function initBlockchain() {
  try {
    if (!BETTING_CONTRACT || !OPERATOR_KEY || OPERATOR_KEY === 'your_private_key_here') {
      console.warn('⚠️  Blockchain not configured — running in DEMO mode (no on-chain betting)');
      console.warn('   Set OPERATOR_PRIVATE_KEY and BETTING_CONTRACT in .env to enable');
      return false;
    }
    provider = new ethers.JsonRpcProvider(RPC_URL, { name: 'monad-testnet', chainId: CHAIN_ID });
    operatorWallet = new ethers.Wallet(OPERATOR_KEY, provider);
    contract = new ethers.Contract(BETTING_CONTRACT, CONTRACT_ABI, operatorWallet);
    console.log(`✓ Blockchain connected: operator=${operatorWallet.address}`);
    console.log(`  Contract: ${BETTING_CONTRACT}`);
    return true;
  } catch (err) {
    console.error('✗ Blockchain init failed:', err.message);
    return false;
  }
}

const blockchainReady = initBlockchain();

// ══════════════════════════════════════════════════════════════
// ══  GAME LIFECYCLE                                         ══
// ══════════════════════════════════════════════════════════════

/**
 * Start a new game cycle: open betting → wait → start playing.
 */
async function startNewGame() {
  if (gamePhase !== 'idle') {
    console.log('Game already in progress');
    return { success: false, error: 'Game in progress' };
  }

  matchNumber++;

  // Generate a unique match ID for the current run.
  currentGameId = `moodsurvivor_${matchNumber}_${Date.now()}`;
  currentGameIdBytes = ethers.id(currentGameId); // keccak256

  // Reset engine + agent
  gameEngine = new GridSurvivorEngine();
  agent = new AgentPlayer(ESP32_URL);

  // Fetch initial mood from ESP32
  await agent.fetchMood();

  // ── Open betting on-chain (operator tx) ──
  gamePhase = 'betting';
  bettingData = { overPool: '0', underPool: '0', threshold: THRESHOLD, bettorCount: 0 };

  if (blockchainReady) {
    try {
      console.log(`📋 Opening game on-chain: ${currentGameId} (threshold: ${THRESHOLD})`);
      const tx = await contract.openGame(currentGameIdBytes, THRESHOLD);
      await tx.wait();
      console.log(`✓ Betting open on-chain (tx: ${tx.hash})`);
    } catch (err) {
      console.error('✗ openGame failed:', err.message);
    }
  }

  // Broadcast to all connected clients
  io.emit('gamePhase', {
    phase: 'betting',
    gameId: currentGameId,
    gameIdBytes: currentGameIdBytes,
    threshold: THRESHOLD,
    matchNumber,
    timeLeft: BETTING_DURATION / 1000,
    agentInfo: agent.getInfo(),
  });
  io.emit('agentInfo', agent.getInfo());

  console.log(`\n🎮 ═══ GAME #${matchNumber}: ${currentGameId} ═══`);
  console.log(`   Threshold: ${THRESHOLD} score | Betting open for ${BETTING_DURATION / 1000}s`);
  console.log(`   Agent mood: ${agent.personality.emoji} ${agent.currentMood}`);
  if (agent.sensorData) {
    console.log(`   Sensor: ${agent.sensorData.temperature}°C, ${agent.sensorData.humidity}%`);
  }
  console.log('');

  // Countdown timer for UI (broadcast every second)
  let bettingTimeLeft = BETTING_DURATION / 1000;
  const countdownInterval = setInterval(() => {
    bettingTimeLeft--;
    io.emit('bettingCountdown', { timeLeft: bettingTimeLeft });
    if (bettingTimeLeft <= 0) clearInterval(countdownInterval);
  }, 1000);

  // Auto-start game after betting period
  setTimeout(() => {
    clearInterval(countdownInterval);
    startPlaying();
  }, BETTING_DURATION);

  return { success: true, gameId: currentGameId, gameIdBytes: currentGameIdBytes, threshold: THRESHOLD, matchNumber };
}

/**
 * Close betting on-chain + start the game loop.
 */
async function startPlaying() {
  if (gamePhase !== 'betting') return;

  // ── Close betting on-chain (operator tx) ──
  if (blockchainReady) {
    try {
      const tx = await contract.closeGame(currentGameIdBytes);
      await tx.wait();
      console.log('✓ Betting closed on-chain');
    } catch (err) {
      console.error('✗ closeGame failed:', err.message);
    }
  }

  gamePhase = 'playing';
  io.emit('gamePhase', {
    phase: 'playing',
    gameId: currentGameId,
    matchNumber,
  });

  console.log('🎬 Game starting! MoodSurvivor is live...\n');

  // ── Game loop (runs every ROUND_INTERVAL ms) ──
  gameInterval = setInterval(async () => {
    if (roundInProgress) {
      console.warn('⏳ Previous round still resolving, skipping this tick');
      return;
    }

    roundInProgress = true;
    try {
      await runGameRound();
    } catch (err) {
      console.error('Game round error:', err.message);
    } finally {
      roundInProgress = false;
    }
  }, ROUND_INTERVAL);
}

/**
 * Execute one game round.
 *
 * Flow: Agent decides move → Engine ticks → State broadcast → Check game over
 */
async function runGameRound() {
  if (!gameEngine || gameEngine.gameOver || gamePhase !== 'playing') {
    if (gamePhase === 'playing') await endGame();
    return;
  }

  // Agent decides (fetches ESP32 mood internally)
  const adjacentInfo = gameEngine.getAdjacentInfo();
  const gameState = gameEngine.getState();
  const move = await agent.decide(gameState, adjacentInfo);

  // Execute round in engine
  const newState = gameEngine.tick(move);

  // Broadcast full state to all clients
  io.emit('gameState', {
    ...newState,
    gameId: currentGameId,
    threshold: THRESHOLD,
    matchNumber,
    agentInfo: agent.getInfo(),
  });

  // Broadcast agent's thought process separately (for the UI panel)
  io.emit('agentThought', {
    thought: agent.thoughtProcess,
    scores: agent.decisionScores,
    move,
    mood: agent.currentMood,
    emoji: agent.personality.emoji,
  });

  // Broadcast notable events (phase changes, hits, bonuses)
  if (newState.events && newState.events.length > 0) {
    for (const event of newState.events) {
      io.emit('gameEvent', event);
    }
  }

  // Console log
  const hitStr = newState.lastDamage ? ' 💥 HIT!' : '';
  const bonusStr = newState.lastBonus ? ' ⭐ BONUS!' : '';
  const puStr = newState.lastPowerUp ? ' 💚 HEAL!' : '';
  console.log(`  [${newState.phase}] R${newState.round}: ${move} → (${newState.agentPos.x},${newState.agentPos.y}) | ❤️${newState.lives} | Score:${newState.score} | 💀${newState.dangerTiles.length}${hitStr}${bonusStr}${puStr}`);

  // Check game over
  if (newState.gameOver) {
    await endGame();
  }
}

/**
 * End game: resolve betting + auto-distribute winnings.
 */
async function endGame() {
  if (gamePhase !== 'playing') return;

  clearInterval(gameInterval);
  gameInterval = null;
  roundInProgress = false;
  gamePhase = 'finished';

  const finalState = gameEngine.getState();
  const finalScore = finalState.score;
  const overWon = finalScore > THRESHOLD;

  console.log(`\n🏁 ═══ GAME #${matchNumber} OVER! ═══`);
  console.log(`   Final Score: ${finalScore}`);
  console.log(`   Threshold: ${THRESHOLD}`);
  console.log(`   Result: ${overWon ? 'OVER ✅' : 'UNDER ✅'} (${finalScore} ${overWon ? '>' : '≤'} ${THRESHOLD})`);
  console.log(`   Rounds survived: ${finalState.round}`);
  console.log(`   Won (survived all): ${finalState.won}`);
  console.log(`   Best streak: ${finalState.bestStreak}`);
  console.log(`   Bonuses collected: ${finalState.totalBonuses}`);

  // ── Resolve on-chain (operator reports honest result) ──
  if (blockchainReady) {
    try {
      console.log('📋 Resolving game on-chain...');
      const tx = await contract.resolveGame(currentGameIdBytes, finalScore);
      await tx.wait();
      console.log(`✓ Resolved on-chain (tx: ${tx.hash})`);

      // ── Auto-distribute winnings ──
      autoDistributeWinnings(currentGameIdBytes, overWon).catch(err =>
        console.error('✗ autoDistributeWinnings failed:', err.message),
      );
    } catch (err) {
      console.error('✗ resolveGame failed:', err.message);
    }
  }

  // Save to history
  gameHistory.unshift({
    gameId: currentGameId,
    matchNumber,
    score: finalScore,
    rounds: finalState.round,
    threshold: THRESHOLD,
    result: overWon ? 'OVER' : 'UNDER',
    won: finalState.won,
    mood: agent.currentMood,
    bestStreak: finalState.bestStreak,
    totalBonuses: finalState.totalBonuses,
    timestamp: Date.now(),
  });
  if (gameHistory.length > 10) gameHistory.pop();

  // Broadcast game over to all clients
  io.emit('gameOver', {
    gameId: currentGameId,
    gameIdBytes: currentGameIdBytes,
    matchNumber,
    score: finalScore,
    rounds: finalState.round,
    threshold: THRESHOLD,
    result: overWon ? 'OVER' : 'UNDER',
    won: finalState.won,
    bestStreak: finalState.bestStreak,
    totalDodged: finalState.totalDodged,
    totalHits: finalState.totalHits,
    totalBonuses: finalState.totalBonuses,
    totalPowerUps: finalState.totalPowerUps,
    mood: agent.currentMood,
    agentInfo: agent.getInfo(),
    contractAddress: BETTING_CONTRACT,
    chainId: CHAIN_ID,
  });

  io.emit('gamePhase', { phase: 'finished', matchNumber });

  // Auto-start next game
  console.log(`\n⏳ Next game in ${NEXT_GAME_DELAY / 1000} seconds...\n`);
  setTimeout(() => {
    gamePhase = 'idle';
    startNewGame();
  }, NEXT_GAME_DELAY);
}

// ══════════════════════════════════════════════════════════════
// ══  AUTO-DISTRIBUTE WINNINGS                               ══
// ══════════════════════════════════════════════════════════════

/**
 * Auto-distribute winnings to all winning bettors via claimFor().
 * Called immediately after resolveGame().
 */
async function autoDistributeWinnings(gameIdBytes, overWon) {
  try {
    // Get bettors from the winning side
    const winnerAddresses = overWon
      ? await contract.getOverBettors(gameIdBytes)
      : await contract.getUnderBettors(gameIdBytes);

    if (!winnerAddresses || winnerAddresses.length === 0) {
      console.log('📋 No winning bettors to distribute to');
      return;
    }

    console.log(`\n💰 Auto-distributing winnings to ${winnerAddresses.length} winner(s)...`);

    for (const addr of winnerAddresses) {
      try {
        // Check claimable amount
        const claimable = await contract.getClaimable(gameIdBytes, addr);
        if (claimable === 0n) {
          console.log(`   ${addr}: nothing to claim, skipping`);
          continue;
        }

        const claimableMON = ethers.formatEther(claimable);
        console.log(`   ${addr}: claiming ${claimableMON} MON...`);

        // Operator claims on behalf of winner
        const tx = await contract.claimFor(addr, gameIdBytes);
        await tx.wait();

        console.log(`   ✅ Claimed ${claimableMON} MON for ${addr} (tx: ${tx.hash})`);

        // Notify all connected clients
        io.emit('winningsDistributed', {
          gameId: currentGameId,
          bettorAddress: addr,
          payout: claimable.toString(),
          payoutMON: claimableMON,
          txHash: tx.hash,
        });
      } catch (err) {
        console.error(`   ✗ claimFor(${addr}) failed:`, err.message);
      }
    }

    console.log('💰 Auto-distribution complete\n');
  } catch (err) {
    console.error('autoDistributeWinnings error:', err.message);
  }
}

// ══════════════════════════════════════════════════════════════
// ══  API ENDPOINTS                                          ══
// ══════════════════════════════════════════════════════════════

app.get('/api/status', async (req, res) => {
  // Optionally refresh on-chain pool data
  let chainPools = null;
  if (blockchainReady && currentGameIdBytes) {
    try {
      const game = await contract.getGame(currentGameIdBytes);
      chainPools = {
        status: Number(game[0]),
        threshold: Number(game[1]),
        result: game[2],
        actualScore: Number(game[3]),
        overPool: ethers.formatEther(game[4]),
        underPool: ethers.formatEther(game[5]),
      };
    } catch (err) {
      // Ignore read errors
    }
  }

  res.json({
    gamePhase,
    gameId: currentGameId,
    gameIdBytes: currentGameIdBytes,
    matchNumber,
    threshold: THRESHOLD,
    gameState: gameEngine ? gameEngine.getState() : null,
    agentInfo: agent ? agent.getInfo() : null,
    betting: chainPools || bettingData,
    history: gameHistory,
    contract: {
      address: BETTING_CONTRACT,
      chainId: CHAIN_ID,
      rpcUrl: RPC_URL,
      blockchainReady,
    },
    nova: {
      enabled: NOVA_ENABLED,
      region: AWS_REGION,
      modelId: BEDROCK_MODEL_ID,
    },
  });
});

app.get('/api/agent', (req, res) => {
  res.json(agent ? agent.getInfo() : { mood: 'UNKNOWN', sensor: null });
});

app.post('/api/start-game', async (req, res) => {
  const result = await startNewGame();
  res.json(result);
});

// Expose contract info for the UI to build ethers.Contract
app.get('/api/contract-info', (req, res) => {
  res.json({
    address: BETTING_CONTRACT,
    chainId: CHAIN_ID,
    rpcUrl: RPC_URL,
    abi: CONTRACT_ABI,
    threshold: THRESHOLD,
    currentGameId,
    currentGameIdBytes,
    matchNumber,
    blockchainReady,
  });
});

app.get('/api/history', (req, res) => {
  res.json(gameHistory);
});

// SPA fallback: serve the built React app when available.
if (useReactBuild) {
  app.get('*', (req, res) => {
    res.sendFile(path.join(reactBuildPath, 'index.html'));
  });
} else {
  app.get('/', (req, res) => {
    res.type('text/plain').send('MoodSurvivor backend is running. Build or deploy ui-react separately for the frontend.');
  });
}

// ══════════════════════════════════════════════════════════════
// ══  SOCKET.IO (real-time updates)                          ══
// ══════════════════════════════════════════════════════════════

io.on('connection', (socket) => {
  console.log(`👤 Client connected: ${socket.id} (total: ${io.engine.clientsCount})`);

  // Send current state immediately to new clients.
  socket.emit('gamePhase', {
    phase: gamePhase,
    gameId: currentGameId,
    gameIdBytes: currentGameIdBytes,
    threshold: THRESHOLD,
    matchNumber,
  });

  if (gameEngine) {
    socket.emit('gameState', {
      ...gameEngine.getState(),
      gameId: currentGameId,
      threshold: THRESHOLD,
      matchNumber,
      agentInfo: agent ? agent.getInfo() : null,
    });
  }

  if (agent) {
    socket.emit('agentInfo', agent.getInfo());
  }

  // Send contract info for MetaMask integration
  socket.emit('contractInfo', {
    address: BETTING_CONTRACT,
    chainId: CHAIN_ID,
    rpcUrl: RPC_URL,
    abi: CONTRACT_ABI,
    blockchainReady,
  });

  // Send game history
  socket.emit('gameHistory', gameHistory);

  // ── Handle bet notifications from UI ──
  socket.on('betPlaced', (data) => {
    console.log(`💰 Bet: ${data.bettor} → ${data.side} (${data.amount} MON)`);
    bettingData.bettorCount++;
    if (data.side === 'OVER') {
      bettingData.overPool = (parseFloat(bettingData.overPool) + parseFloat(data.amount || '0')).toString();
    } else {
      bettingData.underPool = (parseFloat(bettingData.underPool) + parseFloat(data.amount || '0')).toString();
    }
    io.emit('bettingUpdate', {
      ...bettingData,
      lastBet: data,
    });
  });

  socket.on('disconnect', () => {
    console.log(`👤 Client disconnected: ${socket.id}`);
  });
});

// ══════════════════════════════════════════════════════════════
// ══  START SERVER                                           ══
// ══════════════════════════════════════════════════════════════

server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('╔═══════════════════════════════════════════════════════════╗');
  console.log('║           MoodSurvivor — Game Server                      ║');
  console.log('╠═══════════════════════════════════════════════════════════╣');
  console.log(`║  🌐 UI:        http://localhost:${PORT}                     ║`);
  console.log(`║  📡 ESP32:     ${ESP32_URL.padEnd(35)}║`);
  console.log(`║  ⛓️  Chain:     Monad Testnet (${CHAIN_ID})                   ║`);
  console.log(`║  📋 Contract:  ${(BETTING_CONTRACT || '(demo mode)').slice(0, 35).padEnd(35)}║`);
  console.log(`║  🎯 Threshold: ${THRESHOLD} score                              ║`);
  console.log(`║  ⏱️  Round:     ${ROUND_INTERVAL}ms (60 rounds = 3 min)           ║`);
  console.log(`║  🔗 Chain:     ${blockchainReady ? '✓ Ready' : '⚠️  Demo mode'}                           ║`);
  console.log('╚═══════════════════════════════════════════════════════════╝');
  console.log('');
  console.log(`Amazon Nova: ${NOVA_ENABLED ? `enabled (${BEDROCK_MODEL_ID} @ ${AWS_REGION})` : 'disabled (local heuristic only)'}`);
  console.log('');
  console.log('Game Phases:');
  console.log('  CALM  (R1-20)  → Few dangers, many power-ups');
  console.log('  STORM (R21-40) → More dangers, bonus tiles, danger waves');
  console.log('  CHAOS (R41-60) → Max danger, shrinking zone, boss tiles');
  console.log('');
  console.log('Auto-distribute: Winning bettors receive MON automatically');
  console.log('');

  // Auto-start first game
  console.log('🚀 Auto-starting first game in 5 seconds...\n');
  setTimeout(() => startNewGame(), 5000);
});
