/**
 * MoodSurvivor — Amazon Nova hybrid agent.
 *
 * The ESP32 supplies real-world room mood, Amazon Nova refreshes strategy only
 * when the game meaningfully changes, and local scoring logic picks a legal
 * move every round so the match stays smooth even if Bedrock is slow.
 */

const { BedrockStrategyClient } = require('./bedrock-client');

const MOOD_CONFIG = {
  HEATED: { aggression: 0.9, caution: 0.1, speed: 0.9, chaos: 0.2, laziness: 0.0, emoji: '🔥', music: 'intense' },
  CHILL: { aggression: 0.5, caution: 0.5, speed: 0.5, chaos: 0.1, laziness: 0.1, emoji: '😎', music: 'lofi' },
  COLD: { aggression: 0.2, caution: 0.9, speed: 0.3, chaos: 0.0, laziness: 0.2, emoji: '🥶', music: 'ambient' },
  HUMID: { aggression: 0.6, caution: 0.3, speed: 0.7, chaos: 0.6, laziness: 0.0, emoji: '💧', music: 'electronic' },
  DRY: { aggression: 0.5, caution: 0.7, speed: 0.6, chaos: 0.0, laziness: 0.0, emoji: '🏜️', music: 'focus' },
  SLEEPY: { aggression: 0.3, caution: 0.4, speed: 0.2, chaos: 0.1, laziness: 0.6, emoji: '😴', music: 'sleepy' },
};

const MOVE_NAMES = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'STAY'];
const OPPOSITE_MOVE = { UP: 'DOWN', DOWN: 'UP', LEFT: 'RIGHT', RIGHT: 'LEFT', STAY: '' };

function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function clamp(value, min = 0, max = 1, fallback = 0.5) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function shortText(value, maxLength = 160, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed.slice(0, maxLength);
}

function normalizeMove(move) {
  if (typeof move !== 'string') return null;
  const upper = move.trim().toUpperCase();
  return MOVE_NAMES.includes(upper) ? upper : null;
}

function normalizeMoveList(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const result = [];
  for (const item of value) {
    const move = normalizeMove(item);
    if (move && !seen.has(move)) {
      seen.add(move);
      result.push(move);
    }
  }
  return result;
}

class AgentPlayer {
  constructor(esp32Url) {
    this.esp32Url = esp32Url || process.env.ESP32_URL || 'http://10.0.0.2';
    this.currentMood = 'CHILL';
    this.personality = { ...MOOD_CONFIG.CHILL };
    this.sensorData = null;
    this.lastFetchTime = 0;
    this.fetchInterval = 5000; // DHT11 is slow and updates infrequently.
    this.moveHistory = [];
    this.thoughtProcess = '';
    this.decisionScores = {};

    this.novaEnabled = parseBoolean(process.env.NOVA_ENABLED, false);
    this.novaReplanEveryRounds = Math.max(1, parseInt(process.env.NOVA_REPLAN_EVERY_ROUNDS || '5', 10));
    this.strategyState = null;
    this.lastReplanRound = -1;
    this.lastReplanPhase = 'CALM';
    this.lastReplanMood = this.currentMood;
    this.lastReplanReason = 'heuristic_only';
    this.lastStrategySource = 'heuristic';
    this.lastNovaError = null;

    this.bedrockClient = new BedrockStrategyClient({
      enabled: this.novaEnabled,
      region: process.env.AWS_REGION || 'us-east-1',
      modelId: process.env.BEDROCK_MODEL_ID || 'amazon.nova-micro-v1:0',
      timeoutMs: parseInt(process.env.NOVA_TIMEOUT_MS || '1500', 10),
      maxOutputTokens: parseInt(process.env.NOVA_MAX_OUTPUT_TOKENS || '120', 10),
      temperature: clamp(process.env.NOVA_TEMPERATURE, 0, 1, 0.2),
      topP: clamp(process.env.NOVA_TOP_P, 0, 1, 0.9),
    });
    this.novaEnabled = this.bedrockClient.isEnabled();
  }

  getBasePersonality() {
    return { ...(MOOD_CONFIG[this.currentMood] || MOOD_CONFIG.CHILL) };
  }

  applyCurrentPersonality() {
    const base = this.getBasePersonality();
    if (!this.strategyState) {
      this.personality = base;
      return;
    }

    this.personality = {
      ...base,
      aggression: clamp(this.strategyState.aggression, 0, 1, base.aggression),
      caution: clamp(this.strategyState.caution, 0, 1, base.caution),
      speed: clamp(this.strategyState.speed, 0, 1, base.speed),
      chaos: clamp(this.strategyState.chaos, 0, 1, base.chaos),
      laziness: clamp(this.strategyState.laziness, 0, 1, base.laziness),
    };
  }

  async fetchMood() {
    const now = Date.now();
    if (now - this.lastFetchTime < this.fetchInterval && this.sensorData) {
      return;
    }

    try {
      const response = await fetch(`${this.esp32Url}/mood`);
      if (!response.ok) throw new Error(`ESP32 returned ${response.status}`);

      this.sensorData = await response.json();
      this.currentMood = this.sensorData.mood || 'CHILL';
      this.lastFetchTime = now;
      this.applyCurrentPersonality();

      console.log(
        `🌡️ Sensor: ${this.sensorData.temperature}°C, ${this.sensorData.humidity}% -> Mood: ${this.personality.emoji} ${this.currentMood}`,
      );
    } catch (err) {
      console.warn(`⚠️ ESP32 unreachable (${err.message}), using mood: ${this.currentMood}`);
      this.applyCurrentPersonality();
    }
  }

  shouldReplan(gameState) {
    if (!this.novaEnabled) {
      return { should: false, reason: 'nova_disabled' };
    }

    if (!this.strategyState) {
      return { should: true, reason: 'game_start' };
    }

    if (this.currentMood !== this.lastReplanMood) {
      return { should: true, reason: 'mood_changed' };
    }

    if (gameState.phase !== this.lastReplanPhase) {
      return { should: true, reason: 'phase_changed' };
    }

    if (gameState.lastDamage) {
      return { should: true, reason: 'damage_taken' };
    }

    if (gameState.lastPowerUp) {
      return { should: true, reason: 'powerup_collected' };
    }

    if (gameState.lives <= 1 && this.strategyState.strategyMode !== 'survive') {
      return { should: true, reason: 'low_lives' };
    }

    if (gameState.round - this.lastReplanRound >= this.novaReplanEveryRounds) {
      return { should: true, reason: 'round_checkpoint' };
    }

    return { should: false, reason: 'cached_strategy' };
  }

  summarizeAdjacentInfo(adjacentInfo) {
    const summary = {};
    for (const move of MOVE_NAMES) {
      const info = adjacentInfo[move];
      summary[move] = info
        ? {
            valid: info.valid,
            wall: info.wall,
            danger: info.danger,
            boss: info.boss,
            deadZone: info.deadZone,
            powerUp: info.powerUp,
            bonus: info.bonus,
            x: info.x,
            y: info.y,
          }
        : null;
    }

    if (adjacentInfo._twoAhead) {
      summary.twoAhead = {};
      for (const move of MOVE_NAMES) {
        summary.twoAhead[move] = adjacentInfo._twoAhead[move] || null;
      }
    }

    return summary;
  }

  buildRoundContext(gameState, adjacentInfo, replanReason) {
    return {
      replanReason,
      mood: this.currentMood,
      sensor: this.sensorData
        ? {
            temperature: this.sensorData.temperature,
            humidity: this.sensorData.humidity,
            timestamp: this.sensorData.timestamp || null,
          }
        : null,
      game: {
        round: gameState.round,
        maxRounds: gameState.maxRounds,
        phase: gameState.phase,
        score: gameState.score,
        lives: gameState.lives,
        maxLives: gameState.maxLives,
        streak: gameState.streak,
        bestStreak: gameState.bestStreak,
        shrinkLevel: gameState.shrinkLevel,
        agentPos: gameState.agentPos,
        lastMove: gameState.lastMove,
        lastDamage: gameState.lastDamage,
        lastBonus: gameState.lastBonus,
        lastPowerUp: gameState.lastPowerUp,
        counts: {
          dangerTiles: gameState.dangerTiles.length,
          powerUps: gameState.powerUps.length,
          bonusTiles: gameState.bonusTiles.length,
          bossTiles: gameState.bossTiles.length,
          deadZoneTiles: gameState.deadZone.length,
        },
      },
      nearby: this.summarizeAdjacentInfo(adjacentInfo),
      recentMoves: this.moveHistory.slice(-5),
      currentStrategy: this.strategyState
        ? {
            strategyMode: this.strategyState.strategyMode,
            moveAdvice: this.strategyState.moveAdvice,
            preferredMoves: this.strategyState.preferredMoves,
            avoidMoves: this.strategyState.avoidMoves,
            confidence: this.strategyState.confidence,
          }
        : null,
    };
  }

  normalizeStrategy(rawStrategy) {
    const base = this.getBasePersonality();
    const strategy = rawStrategy && typeof rawStrategy === 'object' ? rawStrategy : {};

    return {
      strategyMode: shortText(strategy.strategyMode, 40, 'balanced_survival'),
      aggression: clamp(strategy.aggression, 0, 1, base.aggression),
      caution: clamp(strategy.caution, 0, 1, base.caution),
      speed: clamp(strategy.speed, 0, 1, base.speed),
      chaos: clamp(strategy.chaos, 0, 1, base.chaos),
      laziness: clamp(strategy.laziness, 0, 1, base.laziness),
      confidence: clamp(strategy.confidence, 0, 1, 0.5),
      moveAdvice: normalizeMove(strategy.moveAdvice),
      preferredMoves: normalizeMoveList(strategy.preferredMoves),
      avoidMoves: normalizeMoveList(strategy.avoidMoves),
      reason: shortText(strategy.reason, 180, 'Nova updated the current strategy.'),
    };
  }

  async refreshStrategyWithNova(gameState, adjacentInfo, replanReason) {
    try {
      const rawStrategy = await this.bedrockClient.getStrategy(
        this.buildRoundContext(gameState, adjacentInfo, replanReason),
      );

      this.strategyState = this.normalizeStrategy(rawStrategy);
      this.lastReplanRound = gameState.round;
      this.lastReplanPhase = gameState.phase;
      this.lastReplanMood = this.currentMood;
      this.lastReplanReason = replanReason;
      this.lastStrategySource = 'nova';
      this.lastNovaError = null;
      this.applyCurrentPersonality();

      console.log(
        `🧠 Nova replan (${replanReason}) -> ${this.strategyState.strategyMode} | advice=${this.strategyState.moveAdvice || 'none'}`,
      );
    } catch (err) {
      this.lastNovaError = err.message;
      this.lastReplanReason = `${replanReason}_failed`;

      if (this.strategyState) {
        this.lastStrategySource = 'nova_cached';
        console.warn(`⚠️ Nova replan failed (${err.message}), keeping previous strategy`);
      } else {
        this.lastStrategySource = 'heuristic_fallback';
        console.warn(`⚠️ Nova unavailable (${err.message}), falling back to local heuristic`);
      }

      this.applyCurrentPersonality();
    }
  }

  applyStrategyBias(move, info, score, gameState) {
    if (!this.strategyState) return score;

    let nextScore = score;
    const confidence = this.strategyState.confidence || 0.5;
    const mode = this.strategyState.strategyMode || '';

    if (this.strategyState.moveAdvice === move) {
      nextScore += 45 * confidence;
    }

    const preferredIndex = this.strategyState.preferredMoves.indexOf(move);
    if (preferredIndex !== -1) {
      nextScore += Math.max(8, 24 - preferredIndex * 6) * confidence;
    }

    if (this.strategyState.avoidMoves.includes(move)) {
      nextScore -= 35 * confidence;
    }

    if (mode.includes('survive') && !info.danger && !info.deadZone && !info.boss) {
      nextScore += 12;
    }

    if (mode.includes('bonus') && info.bonus) {
      nextScore += 18;
    }

    if (mode.includes('power') && info.powerUp) {
      nextScore += 18;
    }

    if (mode.includes('aggressive') && !info.wall && !info.boss) {
      nextScore += 6;
    }

    if (mode.includes('panic') && gameState.lives <= 1 && (info.danger || info.deadZone)) {
      nextScore -= 25;
    }

    return nextScore;
  }

  buildThoughtProcess(gameState, adjacentInfo, bestMove, bestScore) {
    const { aggression, caution, chaos } = this.personality;
    const { phase, lives, maxLives, score } = gameState;

    const dangerMoves = Object.entries(adjacentInfo)
      .filter(([name, info]) => name !== '_twoAhead' && info.danger)
      .map(([name]) => name);

    const safeMoves = Object.entries(adjacentInfo)
      .filter(([name, info]) => name !== '_twoAhead' && info.valid && !info.danger && !info.wall && !info.boss && !info.deadZone)
      .map(([name]) => name);

    const bonusMoves = Object.entries(adjacentInfo)
      .filter(([name, info]) => name !== '_twoAhead' && info.bonus)
      .map(([name]) => name);

    const novaStatus = !this.novaEnabled
      ? 'disabled'
      : this.lastStrategySource === 'nova'
        ? `active (${this.strategyState.strategyMode})`
        : this.lastStrategySource;

    this.thoughtProcess = [
      `${this.personality.emoji} Mood: ${this.currentMood} | Phase: ${phase}`,
      this.sensorData ? `🌡️ ${this.sensorData.temperature}°C | 💧${this.sensorData.humidity}%` : '',
      `🧠 Nova: ${novaStatus}`,
      this.strategyState ? `📋 Plan: ${this.strategyState.reason}` : '📋 Plan: local heuristic only',
      this.lastReplanReason ? `🔄 Trigger: ${this.lastReplanReason}` : '',
      `⚡ Aggro:${(aggression * 100).toFixed(0)}% Caution:${(caution * 100).toFixed(0)}% Chaos:${(chaos * 100).toFixed(0)}%`,
      `❤️ Lives: ${lives}/${maxLives} | Score: ${score}`,
      dangerMoves.length > 0 ? `⚠️ Danger: ${dangerMoves.join(', ')}` : '✅ All clear around',
      safeMoves.length > 0 ? `🎯 Safe: ${safeMoves.join(', ')}` : '🚨 NO SAFE MOVES!',
      bonusMoves.length > 0 ? `⭐ Bonus nearby: ${bonusMoves.join(', ')}` : '',
      this.lastNovaError && this.lastStrategySource !== 'nova' ? `⚠️ Fallback: ${this.lastNovaError}` : '',
      `→ Chose: ${bestMove} (score: ${bestScore.toFixed(0)})`,
    ].filter(Boolean).join('\n');
  }

  chooseMoveWithLocalScoring(gameState, adjacentInfo) {
    const { aggression, caution, chaos, laziness } = this.personality;
    const { phase, lives, maxLives, score, gridSize } = gameState;
    const scores = {};
    const centerX = Math.floor(gridSize / 2);
    const centerY = Math.floor(gridSize / 2);
    const twoAhead = adjacentInfo._twoAhead || {};

    if (Math.random() < laziness * 0.4) {
      this.decisionScores = { STAY: 999 };
      return { move: 'STAY', score: 999 };
    }

    if (Math.random() < chaos * 0.2) {
      const validMoves = MOVE_NAMES.filter((move) => {
        const info = adjacentInfo[move];
        return info && info.valid && !info.wall && !info.boss;
      });
      if (validMoves.length > 0) {
        const randomMove = validMoves[Math.floor(Math.random() * validMoves.length)];
        this.decisionScores = validMoves.reduce((acc, move) => {
          acc[move] = move === randomMove ? 100 : 0;
          return acc;
        }, {});
        return { move: randomMove, score: 100 };
      }
    }

    for (const move of MOVE_NAMES) {
      const info = adjacentInfo[move];
      let currentScore = 0;

      if (!info || !info.valid || info.wall) {
        scores[move] = -1000;
        continue;
      }

      if (info.boss) {
        scores[move] = -5000;
        continue;
      }

      if (info.deadZone) currentScore -= 200 * (1 + caution);

      if (info.danger) {
        currentScore -= 100 * (1 + caution);
        currentScore += 25 * aggression;
      } else {
        currentScore += 20;
      }

      if (info.powerUp) {
        const lifeNeed = (maxLives - lives) / maxLives;
        currentScore += 40 + (lifeNeed * 100);
        if (phase === 'CHAOS') currentScore += 50;
      }

      if (info.bonus) {
        currentScore += aggression > 0.5 ? 60 * aggression : 15;
        if (phase === 'STORM') currentScore += 20;
      }

      if (twoAhead[move]) {
        if (twoAhead[move].boss) currentScore -= 30;
        if (twoAhead[move].danger) currentScore -= 10 * caution;
        if (twoAhead[move].powerUp) currentScore += 15;
        if (twoAhead[move].bonus) currentScore += 10 * aggression;
      }

      if (aggression > 0.5) {
        const distToCenter = Math.abs(info.x - centerX) + Math.abs(info.y - centerY);
        currentScore += (8 - distToCenter * 2) * aggression;
      }

      if (phase === 'CHAOS') {
        const isNearEdge = info.x <= 1 || info.x >= gridSize - 2 || info.y <= 1 || info.y >= gridSize - 2;
        if (isNearEdge) currentScore -= 30;
      }

      if (caution > 0.6 && phase !== 'CHAOS') {
        const isEdge = info.x === 0 || info.x === gridSize - 1 || info.y === 0 || info.y === gridSize - 1;
        if (isEdge) currentScore += 12 * caution;
      }

      if (this.moveHistory.length > 0 && move === OPPOSITE_MOVE[this.moveHistory[this.moveHistory.length - 1]]) {
        currentScore -= 8;
      }

      if (move === 'STAY' && !info.danger && !info.deadZone) {
        currentScore += 5 * caution;
        if (phase === 'CHAOS') currentScore -= 10;
      }

      if (phase === 'CALM') {
        currentScore += 3;
      } else if (phase === 'STORM' && !info.danger) {
        currentScore += 5;
      }

      if (lives <= 1 && (info.danger || info.deadZone)) {
        currentScore -= 35;
      }

      currentScore = this.applyStrategyBias(move, info, currentScore, gameState);
      scores[move] = currentScore;
    }

    const sortedMoves = Object.entries(scores).sort((a, b) => b[1] - a[1]);
    this.decisionScores = scores;
    return { move: sortedMoves[0][0], score: sortedMoves[0][1] };
  }

  async decide(gameState, adjacentInfo) {
    await this.fetchMood();

    const replan = this.shouldReplan(gameState);
    if (replan.should) {
      await this.refreshStrategyWithNova(gameState, adjacentInfo, replan.reason);
    } else {
      this.applyCurrentPersonality();
    }

    const { move, score } = this.chooseMoveWithLocalScoring(gameState, adjacentInfo);
    this.buildThoughtProcess(gameState, adjacentInfo, move, score);

    this.moveHistory.push(move);
    if (this.moveHistory.length > 10) this.moveHistory.shift();

    return move;
  }

  getInfo() {
    return {
      mood: this.currentMood,
      emoji: this.personality.emoji,
      moodEmoji: this.personality.emoji,
      moodMusic: this.personality.music,
      personality: {
        aggression: this.personality.aggression,
        caution: this.personality.caution,
        speed: this.personality.speed,
        chaos: this.personality.chaos,
        laziness: this.personality.laziness,
      },
      sensor: this.sensorData
        ? {
            temperature: this.sensorData.temperature,
            humidity: this.sensorData.humidity,
            timestamp: this.sensorData.timestamp || null,
          }
        : null,
      strategy: this.strategyState,
      nova: {
        enabled: this.novaEnabled,
        modelId: this.bedrockClient.modelId,
        region: this.bedrockClient.region,
        lastReplanRound: this.lastReplanRound,
        lastReplanReason: this.lastReplanReason,
        lastStrategySource: this.lastStrategySource,
        lastError: this.lastNovaError,
      },
      thoughtProcess: this.thoughtProcess,
      decisionScores: this.decisionScores,
      moveHistory: this.moveHistory.slice(-5),
    };
  }
}

module.exports = { AgentPlayer, MOOD_CONFIG, MOVE_NAMES };
