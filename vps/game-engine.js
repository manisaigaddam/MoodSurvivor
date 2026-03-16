/**
 * ╔═══════════════════════════════════════════════════════════╗
 * ║         MoodSurvivor — Grid Game Engine                  ║
 * ╚═══════════════════════════════════════════════════════════╝
 *
 * 8×8 grid. Agent starts at center. 60 rounds × 3s = 3 minutes.
 *
 * THREE PHASES:
 *   Phase 1: CALM   (Rounds 1-20)  — Few dangers, many power-ups
 *   Phase 2: STORM  (Rounds 21-40) — More dangers, bonus tiles, danger waves
 *   Phase 3: CHAOS  (Rounds 41-60) — Max danger, shrinking safe zone, boss tiles
 *
 * TILES:
 *   0 = Safe        (empty)
 *   1 = Danger      (💀 — lose a life)
 *   2 = Agent       (🤖)
 *   3 = Power-up    (💚 — heal +1 life)
 *   4 = Bonus       (⭐ — +2 score, risky placement near danger)
 *   5 = Boss        (☠️  — instakill, persists across rounds in Phase 3)
 *   6 = Dead zone   (🚫 — shrinking edges in Phase 3, permanent danger)
 *
 * SCORING:
 *   Safe round = +1 score
 *   Collect bonus star = +2 extra score
 *   Hit danger/boss/deadzone = lose 1 life (boss = instant death)
 *   Game over: lives=0 or 60 rounds survived
 *
 * The agent's MOOD (from ESP32 sensor) affects how it decides.
 */

const GRID_SIZE = parseInt(process.env.GAME_GRID_SIZE || '8');
const MAX_ROUNDS = 60;       // 60 rounds × 3s = 3 minutes
const STARTING_LIVES = 3;

// Phase boundaries
const PHASE_1_END = 20;  // Rounds 1-20: CALM
const PHASE_2_END = 40;  // Rounds 21-40: STORM
// Rounds 41-60: CHAOS

// Directions agent can move
const MOVES = {
  UP:    { dx: 0,  dy: -1 },
  DOWN:  { dx: 0,  dy: 1 },
  LEFT:  { dx: -1, dy: 0 },
  RIGHT: { dx: 1,  dy: 0 },
  STAY:  { dx: 0,  dy: 0 },
};

class GridSurvivorEngine {
  constructor(gridSize = GRID_SIZE) {
    this.gridSize = gridSize;
    this.reset();
  }

  reset() {
    this.round = 0;
    this.score = 0;
    this.lives = STARTING_LIVES;
    this.maxLives = STARTING_LIVES + 1; // Can go up to 4 with power-ups
    this.gameOver = false;
    this.won = false;

    // Agent starts at center
    this.agentX = Math.floor(this.gridSize / 2);
    this.agentY = Math.floor(this.gridSize / 2);

    // Tile arrays
    this.dangerTiles = [];
    this.powerUps = [];
    this.bonusTiles = [];    // ⭐ bonus score tiles
    this.bossTiles = [];     // ☠️ persistent boss tiles (Phase 3)
    this.deadZone = [];      // 🚫 shrinking edges (Phase 3)

    this.lastMove = 'STAY';
    this.lastDamage = false;
    this.lastBonus = false;
    this.lastPowerUp = false;
    this.roundLog = [];
    this.events = [];        // Notable events this round (for UI)

    // Stats
    this.totalDodged = 0;
    this.totalHits = 0;
    this.totalBonuses = 0;
    this.totalPowerUps = 0;
    this.streak = 0;         // consecutive safe rounds
    this.bestStreak = 0;

    // Phase tracking
    this.phase = 'CALM';
    this.shrinkLevel = 0;    // How many edge layers are dead in CHAOS
  }

  /**
   * Get current phase based on round number.
   */
  getPhase() {
    if (this.round <= PHASE_1_END) return 'CALM';
    if (this.round <= PHASE_2_END) return 'STORM';
    return 'CHAOS';
  }

  /**
   * Advance one round.
   * @param {string} move - Agent's chosen move: UP/DOWN/LEFT/RIGHT/STAY
   * @returns {object} Round result
   */
  tick(move = 'STAY') {
    if (this.gameOver) return this.getState();

    this.round++;
    this.lastMove = move;
    this.lastDamage = false;
    this.lastBonus = false;
    this.lastPowerUp = false;
    this.events = [];

    const prevPhase = this.phase;
    this.phase = this.getPhase();

    // Phase transition events
    if (prevPhase !== this.phase) {
      this.events.push({ type: 'phaseChange', from: prevPhase, to: this.phase });
      if (this.phase === 'STORM') {
        this.events.push({ type: 'announcement', text: '⛈️ STORM PHASE — Dangers increasing!' });
      } else if (this.phase === 'CHAOS') {
        this.events.push({ type: 'announcement', text: '🌪️ CHAOS PHASE — Edges collapsing!' });
      }
    }

    // 1. Update dead zone (shrinking edges in CHAOS phase)
    if (this.phase === 'CHAOS') {
      this.updateDeadZone();
    }

    // 2. Spawn danger tiles (re-randomized each round)
    this.spawnDangers();

    // 3. Maybe spawn bonus tiles (STORM + CHAOS phases only)
    if (this.phase !== 'CALM' && Math.random() < this.getBonusChance()) {
      this.spawnBonus();
    }

    // 4. Maybe spawn power-ups
    if (Math.random() < this.getPowerUpChance()) {
      this.spawnPowerUp();
    }

    // 5. Update boss tiles (CHAOS: spawn persistent threats)
    if (this.phase === 'CHAOS' && this.round % 5 === 1) {
      this.spawnBossTile();
    }

    // 6. Move agent
    const dir = MOVES[move] || MOVES.STAY;
    const newX = this.agentX + dir.dx;
    const newY = this.agentY + dir.dy;

    // Clamp to grid bounds
    if (newX >= 0 && newX < this.gridSize) this.agentX = newX;
    if (newY >= 0 && newY < this.gridSize) this.agentY = newY;

    // 7. Check pickups FIRST (before damage)
    // Power-up pickup
    const puIdx = this.powerUps.findIndex(p => p.x === this.agentX && p.y === this.agentY);
    if (puIdx !== -1) {
      this.lives = Math.min(this.lives + 1, this.maxLives);
      this.powerUps.splice(puIdx, 1);
      this.lastPowerUp = true;
      this.totalPowerUps++;
      this.events.push({ type: 'powerUp', text: '💚 +1 Life!' });
    }

    // Bonus tile pickup
    const bonusIdx = this.bonusTiles.findIndex(b => b.x === this.agentX && b.y === this.agentY);
    if (bonusIdx !== -1) {
      this.score += 2;
      this.bonusTiles.splice(bonusIdx, 1);
      this.lastBonus = true;
      this.totalBonuses++;
      this.events.push({ type: 'bonus', text: '⭐ +2 Score!' });
    }

    // 8. Check damage
    const onDanger = this.dangerTiles.some(d => d.x === this.agentX && d.y === this.agentY);
    const onBoss = this.bossTiles.some(b => b.x === this.agentX && b.y === this.agentY);
    const onDeadZone = this.deadZone.some(d => d.x === this.agentX && d.y === this.agentY);

    if (onBoss) {
      // Boss tile = instant death
      this.lives = 0;
      this.lastDamage = true;
      this.totalHits++;
      this.streak = 0;
      this.events.push({ type: 'bossHit', text: '☠️ BOSS TILE — Instant death!' });
    } else if (onDanger || onDeadZone) {
      this.lives--;
      this.lastDamage = true;
      this.totalHits++;
      this.streak = 0;
      if (onDeadZone) {
        this.events.push({ type: 'deadZoneHit', text: '🚫 Caught in dead zone!' });
      } else {
        this.events.push({ type: 'dangerHit', text: '💥 Hit a danger tile!' });
      }
    } else {
      // Safe round
      this.score++;
      this.totalDodged++;
      this.streak++;
      if (this.streak > this.bestStreak) this.bestStreak = this.streak;
    }

    // 9. Check game over
    if (this.lives <= 0) {
      this.gameOver = true;
      this.won = false;
      this.events.push({ type: 'death', text: `💀 Agent died at round ${this.round}!` });
    } else if (this.round >= MAX_ROUNDS) {
      this.gameOver = true;
      this.won = true;
      this.events.push({ type: 'victory', text: '🏆 Agent survived all 60 rounds!' });
    }

    // 10. Build round log
    this.roundLog.push({
      round: this.round,
      phase: this.phase,
      move,
      agentPos: { x: this.agentX, y: this.agentY },
      dangerCount: this.dangerTiles.length,
      hit: this.lastDamage,
      bonus: this.lastBonus,
      powerUp: this.lastPowerUp,
      lives: this.lives,
      score: this.score,
    });

    return this.getState();
  }

  /**
   * Phase-based danger tile count.
   */
  getDangerCount() {
    if (this.phase === 'CALM') {
      // Rounds 1-20: start with 2, slowly grow to 5
      return 2 + Math.floor(this.round / 7);
    } else if (this.phase === 'STORM') {
      // Rounds 21-40: 5-9 dangers
      return 5 + Math.floor((this.round - PHASE_1_END) / 5);
    } else {
      // CHAOS: 8-14 dangers (on top of dead zone + boss)
      return 8 + Math.floor((this.round - PHASE_2_END) / 4);
    }
  }

  /**
   * Spawn random danger tiles (re-randomized each round).
   */
  spawnDangers() {
    this.dangerTiles = [];
    const dangerCount = this.getDangerCount();
    const maxTiles = Math.floor(this.gridSize * this.gridSize * 0.45);

    const used = new Set();
    // Mark occupied tiles
    for (const b of this.bossTiles) used.add(`${b.x},${b.y}`);
    for (const d of this.deadZone) used.add(`${d.x},${d.y}`);
    // Don't place danger on agent in first 3 rounds
    if (this.round <= 3) used.add(`${this.agentX},${this.agentY}`);

    const count = Math.min(dangerCount, maxTiles);
    for (let i = 0; i < count; i++) {
      let x, y, key;
      let attempts = 0;
      do {
        x = Math.floor(Math.random() * this.gridSize);
        y = Math.floor(Math.random() * this.gridSize);
        key = `${x},${y}`;
        attempts++;
      } while (used.has(key) && attempts < 60);

      if (!used.has(key)) {
        this.dangerTiles.push({ x, y });
        used.add(key);
      }
    }

    // STORM special: "Danger Wave" — one row or column becomes all danger
    if (this.phase === 'STORM' && this.round % 8 === 0) {
      const isRow = Math.random() > 0.5;
      const idx = Math.floor(Math.random() * this.gridSize);
      for (let i = 0; i < this.gridSize; i++) {
        const wx = isRow ? i : idx;
        const wy = isRow ? idx : i;
        const key = `${wx},${wy}`;
        if (!used.has(key)) {
          this.dangerTiles.push({ x: wx, y: wy });
          used.add(key);
        }
      }
      this.events.push({ type: 'dangerWave', text: `🌊 Danger wave on ${isRow ? 'row' : 'col'} ${idx}!` });
    }
  }

  /**
   * Spawn a healing power-up.
   */
  spawnPowerUp() {
    const occupied = this.getOccupiedSet();
    for (let attempt = 0; attempt < 30; attempt++) {
      const x = Math.floor(Math.random() * this.gridSize);
      const y = Math.floor(Math.random() * this.gridSize);
      const key = `${x},${y}`;
      if (!occupied.has(key) && !(x === this.agentX && y === this.agentY)) {
        this.powerUps.push({ x, y });
        return;
      }
    }
  }

  /**
   * Spawn a bonus score tile (placed NEAR danger, risk-reward).
   */
  spawnBonus() {
    if (this.dangerTiles.length === 0) return;
    // Place bonus adjacent to a random danger tile
    const refDanger = this.dangerTiles[Math.floor(Math.random() * this.dangerTiles.length)];
    const dirs = [{ dx: 1, dy: 0 }, { dx: -1, dy: 0 }, { dx: 0, dy: 1 }, { dx: 0, dy: -1 }];
    const shuffled = dirs.sort(() => Math.random() - 0.5);

    const occupied = this.getOccupiedSet();
    for (const dir of shuffled) {
      const bx = refDanger.x + dir.dx;
      const by = refDanger.y + dir.dy;
      if (bx >= 0 && bx < this.gridSize && by >= 0 && by < this.gridSize) {
        const key = `${bx},${by}`;
        if (!occupied.has(key)) {
          this.bonusTiles.push({ x: bx, y: by });
          return;
        }
      }
    }
  }

  /**
   * Spawn a boss tile (persists across rounds, ☠️).
   */
  spawnBossTile() {
    if (this.bossTiles.length >= 4) return; // Cap at 4 boss tiles
    const occupied = this.getOccupiedSet();
    for (let attempt = 0; attempt < 40; attempt++) {
      const x = Math.floor(Math.random() * this.gridSize);
      const y = Math.floor(Math.random() * this.gridSize);
      const key = `${x},${y}`;
      if (!occupied.has(key) && !(x === this.agentX && y === this.agentY)) {
        this.bossTiles.push({ x, y });
        this.events.push({ type: 'bossSpawn', text: `☠️ Boss tile spawned at (${x},${y})!` });
        return;
      }
    }
  }

  /**
   * Update dead zone (shrinking edges in CHAOS phase).
   * Every 7 rounds in CHAOS, another ring of edges becomes permanently dangerous.
   */
  updateDeadZone() {
    const newShrinkLevel = Math.floor((this.round - PHASE_2_END) / 7);
    if (newShrinkLevel > this.shrinkLevel) {
      this.shrinkLevel = newShrinkLevel;
      this.deadZone = [];

      // All cells within shrinkLevel of any edge become dead
      for (let y = 0; y < this.gridSize; y++) {
        for (let x = 0; x < this.gridSize; x++) {
          if (x < this.shrinkLevel || x >= this.gridSize - this.shrinkLevel ||
              y < this.shrinkLevel || y >= this.gridSize - this.shrinkLevel) {
            this.deadZone.push({ x, y });
          }
        }
      }
      this.events.push({ type: 'shrink', text: `🚫 Safe zone shrunk! Edge ring ${this.shrinkLevel} is now dead.` });
    }
  }

  /**
   * Get a set of all occupied tile keys.
   */
  getOccupiedSet() {
    const set = new Set();
    for (const d of this.dangerTiles) set.add(`${d.x},${d.y}`);
    for (const p of this.powerUps) set.add(`${p.x},${p.y}`);
    for (const b of this.bonusTiles) set.add(`${b.x},${b.y}`);
    for (const b of this.bossTiles) set.add(`${b.x},${b.y}`);
    for (const d of this.deadZone) set.add(`${d.x},${d.y}`);
    return set;
  }

  /**
   * Power-up spawn chance based on phase.
   */
  getPowerUpChance() {
    if (this.phase === 'CALM') return 0.18;   // Generous
    if (this.phase === 'STORM') return 0.06;  // Rare
    return 0.03;                              // Very rare in CHAOS
  }

  /**
   * Bonus tile spawn chance based on phase.
   */
  getBonusChance() {
    if (this.phase === 'STORM') return 0.20;  // Frequent in STORM
    if (this.phase === 'CHAOS') return 0.12;  // Still appears
    return 0;                                 // None in CALM
  }

  /**
   * Get full game state (sent to UI + agent).
   */
  getState() {
    // Build visual grid
    const grid = this.createEmptyGrid();

    // Layer 1: Dead zone (lowest priority visual)
    for (const d of this.deadZone) {
      grid[d.y][d.x] = 6;
    }
    // Layer 2: Danger tiles
    for (const d of this.dangerTiles) {
      grid[d.y][d.x] = 1;
    }
    // Layer 3: Boss tiles
    for (const b of this.bossTiles) {
      grid[b.y][b.x] = 5;
    }
    // Layer 4: Power-ups
    for (const p of this.powerUps) {
      grid[p.y][p.x] = 3;
    }
    // Layer 5: Bonus tiles
    for (const b of this.bonusTiles) {
      grid[b.y][b.x] = 4;
    }
    // Layer 6: Agent (top priority)
    grid[this.agentY][this.agentX] = 2;

    return {
      round: this.round,
      maxRounds: MAX_ROUNDS,
      phase: this.phase,
      score: this.score,
      lives: this.lives,
      maxLives: this.maxLives,
      gameOver: this.gameOver,
      won: this.won,
      gridSize: this.gridSize,
      grid,
      agentPos: { x: this.agentX, y: this.agentY },
      dangerTiles: this.dangerTiles,
      powerUps: this.powerUps,
      bonusTiles: this.bonusTiles,
      bossTiles: this.bossTiles,
      deadZone: this.deadZone,
      shrinkLevel: this.shrinkLevel,
      lastMove: this.lastMove,
      lastDamage: this.lastDamage,
      lastBonus: this.lastBonus,
      lastPowerUp: this.lastPowerUp,
      streak: this.streak,
      bestStreak: this.bestStreak,
      totalDodged: this.totalDodged,
      totalHits: this.totalHits,
      totalBonuses: this.totalBonuses,
      totalPowerUps: this.totalPowerUps,
      events: this.events,
    };
  }

  createEmptyGrid() {
    return Array.from({ length: this.gridSize }, () =>
      Array(this.gridSize).fill(0)
    );
  }

  /**
   * Get the danger/opportunity map for agent decision-making.
   * Returns what the agent can "see" in each direction.
   */
  getAdjacentInfo() {
    const dangerSet = new Set(this.dangerTiles.map(d => `${d.x},${d.y}`));
    const puSet = new Set(this.powerUps.map(p => `${p.x},${p.y}`));
    const bonusSet = new Set(this.bonusTiles.map(b => `${b.x},${b.y}`));
    const bossSet = new Set(this.bossTiles.map(b => `${b.x},${b.y}`));
    const deadSet = new Set(this.deadZone.map(d => `${d.x},${d.y}`));
    const info = {};

    for (const [name, dir] of Object.entries(MOVES)) {
      const nx = this.agentX + dir.dx;
      const ny = this.agentY + dir.dy;

      if (nx < 0 || nx >= this.gridSize || ny < 0 || ny >= this.gridSize) {
        info[name] = { valid: false, danger: false, boss: false, deadZone: false, powerUp: false, bonus: false, wall: true };
      } else {
        const key = `${nx},${ny}`;
        info[name] = {
          valid: true,
          danger: dangerSet.has(key),
          boss: bossSet.has(key),
          deadZone: deadSet.has(key),
          powerUp: puSet.has(key),
          bonus: bonusSet.has(key),
          wall: false,
          x: nx,
          y: ny,
        };
      }
    }

    // Also look 2 tiles ahead (for smarter planning)
    info._twoAhead = {};
    for (const [name, dir] of Object.entries(MOVES)) {
      const nx = this.agentX + dir.dx * 2;
      const ny = this.agentY + dir.dy * 2;
      if (nx >= 0 && nx < this.gridSize && ny >= 0 && ny < this.gridSize) {
        const key = `${nx},${ny}`;
        info._twoAhead[name] = {
          danger: dangerSet.has(key),
          boss: bossSet.has(key),
          deadZone: deadSet.has(key),
          powerUp: puSet.has(key),
          bonus: bonusSet.has(key),
        };
      }
    }

    return info;
  }
}

module.exports = { GridSurvivorEngine, MOVES, MAX_ROUNDS, GRID_SIZE, PHASE_1_END, PHASE_2_END };
