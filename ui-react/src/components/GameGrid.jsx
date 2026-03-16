import { useRef, useEffect } from 'react';
import './GameGrid.css';

const TILE_EMOJIS = {
  0: '',     // Safe
  1: '💀',  // Danger
  2: '🤖',  // Agent
  3: '💚',  // Power-up
  4: '⭐',  // Bonus
  5: '☠️',  // Boss
  6: '🚫',  // Dead Zone
};

const TILE_CLASSES = {
  0: 'tile-safe',
  1: 'tile-danger',
  2: 'tile-agent',
  3: 'tile-powerup',
  4: 'tile-bonus',
  5: 'tile-boss',
  6: 'tile-deadzone',
};

export default function GameGrid({ gameState, gamePhase, gameOverData, bettingCountdown }) {
  const gridSize = gameState?.gridSize || 8;
  const grid = gameState?.grid || Array.from({ length: gridSize }, () => Array(gridSize).fill(0));

  // Show overlay when not playing
  const showOverlay = gamePhase === 'idle' || gamePhase === 'betting' || gamePhase === 'finished';

  return (
    <div className="game-grid-container">
      <div
        className={`game-grid phase-border-${gameState?.phase?.toLowerCase() || 'calm'}`}
        style={{
          gridTemplateColumns: `repeat(${gridSize}, 1fr)`,
          gridTemplateRows: `repeat(${gridSize}, 1fr)`,
        }}
      >
        {grid.map((row, y) =>
          row.map((tile, x) => (
            <div
              key={`${x}-${y}`}
              className={`tile ${TILE_CLASSES[tile] || 'tile-safe'} ${gameState?.lastDamage && tile === 2 ? 'tile-hit' : ''} ${gameState?.lastBonus && tile === 2 ? 'tile-bonus-flash' : ''}`}
              title={`(${x},${y}) ${TILE_EMOJIS[tile] || 'safe'}`}
            >
              <span className="tile-emoji">{TILE_EMOJIS[tile]}</span>
            </div>
          ))
        )}
      </div>

      {/* Overlays */}
      {gamePhase === 'idle' && (
        <div className="grid-overlay">
          <div className="overlay-content">
            <span className="overlay-emoji">⏳</span>
            <span className="overlay-text">Waiting for next game...</span>
          </div>
        </div>
      )}

      {gamePhase === 'betting' && (
        <div className="grid-overlay betting-overlay">
          <div className="overlay-content">
            <span className="overlay-emoji">💰</span>
            <span className="overlay-text">Place your bets!</span>
            <span className="overlay-countdown">{bettingCountdown}s</span>
          </div>
        </div>
      )}

      {gameOverData && gamePhase === 'finished' && (
        <div className="grid-overlay gameover-overlay">
          <div className="overlay-content">
            <span className="overlay-emoji">{gameOverData.won ? '🏆' : '💀'}</span>
            <span className="overlay-text">{gameOverData.won ? 'SURVIVED ALL 60 ROUNDS!' : 'AGENT DIED'}</span>
            <span className="overlay-score">Final Score: {gameOverData.score}</span>
          </div>
        </div>
      )}
    </div>
  );
}
