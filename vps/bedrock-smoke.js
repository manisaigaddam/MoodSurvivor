require('dotenv').config();

const { BedrockStrategyClient } = require('./bedrock-client');

async function main() {
  const smokeTimeoutMs = parseInt(process.env.NOVA_SMOKE_TIMEOUT_MS || process.env.NOVA_TIMEOUT_MS || '12000', 10);

  const client = new BedrockStrategyClient({
    enabled: true,
    region: process.env.AWS_REGION || 'us-east-1',
    modelId: process.env.BEDROCK_MODEL_ID || 'us.amazon.nova-lite-v1:0',
    timeoutMs: smokeTimeoutMs,
    maxOutputTokens: parseInt(process.env.NOVA_MAX_OUTPUT_TOKENS || '120', 10),
    temperature: Number(process.env.NOVA_TEMPERATURE || 0.2),
    topP: Number(process.env.NOVA_TOP_P || 0.9),
  });

  console.log(`Testing Amazon Nova in region ${client.region}`);
  console.log(`Model: ${client.modelId}`);
  console.log(`Timeout: ${smokeTimeoutMs}ms`);

  const strategy = await client.getStrategy({
    replanReason: 'smoke_test',
    mood: 'CHILL',
    sensor: {
      temperature: 26.3,
      humidity: 54.2,
      timestamp: Date.now(),
    },
    game: {
      round: 14,
      maxRounds: 60,
      phase: 'STORM',
      score: 17,
      lives: 2,
      maxLives: 4,
      streak: 3,
      bestStreak: 5,
      shrinkLevel: 0,
      agentPos: { x: 4, y: 3 },
      lastMove: 'UP',
      lastDamage: false,
      lastBonus: false,
      lastPowerUp: false,
      counts: {
        dangerTiles: 6,
        powerUps: 1,
        bonusTiles: 1,
        bossTiles: 0,
        deadZoneTiles: 0,
      },
    },
    nearby: {
      UP: { valid: true, wall: false, danger: false, boss: false, deadZone: false, powerUp: false, bonus: false, x: 4, y: 2 },
      DOWN: { valid: true, wall: false, danger: true, boss: false, deadZone: false, powerUp: false, bonus: false, x: 4, y: 4 },
      LEFT: { valid: true, wall: false, danger: false, boss: false, deadZone: false, powerUp: false, bonus: true, x: 3, y: 3 },
      RIGHT: { valid: true, wall: false, danger: false, boss: false, deadZone: false, powerUp: true, bonus: false, x: 5, y: 3 },
      STAY: { valid: true, wall: false, danger: false, boss: false, deadZone: false, powerUp: false, bonus: false, x: 4, y: 3 },
      twoAhead: {
        UP: { danger: false, boss: false, deadZone: false, powerUp: false, bonus: false },
        DOWN: { danger: true, boss: false, deadZone: false, powerUp: false, bonus: false },
        LEFT: { danger: false, boss: false, deadZone: false, powerUp: false, bonus: false },
        RIGHT: { danger: false, boss: false, deadZone: false, powerUp: false, bonus: false },
        STAY: { danger: false, boss: false, deadZone: false, powerUp: false, bonus: false },
      },
    },
    recentMoves: ['RIGHT', 'UP', 'STAY'],
    currentStrategy: null,
  });

  console.log('Nova smoke test succeeded.\n');
  console.log(JSON.stringify(strategy, null, 2));
}

main().catch((err) => {
  console.error(`Nova smoke test failed: ${err.message}`);
  process.exit(1);
});
