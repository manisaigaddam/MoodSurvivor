import './GameHeader.css';

const PHASE_CONFIG = {
  idle: { label: 'IDLE', emoji: '⏳', color: 'var(--text-dim)' },
  betting: { label: 'PLACE YOUR BETS', emoji: '💰', color: 'var(--warning)' },
  playing: { label: 'LIVE', emoji: '🔴', color: 'var(--danger)' },
  finished: { label: 'FINISHED', emoji: '🏁', color: 'var(--success)' },
};

export default function GameHeader({ gamePhase, gameState, matchNumber, threshold, bettingCountdown, gameOverData }) {
  const phaseInfo = PHASE_CONFIG[gamePhase] || PHASE_CONFIG.idle;

  return (
    <div className="game-header">
      <div className="header-row">
        {/* Match Number */}
        <div className="header-item">
          <span className="header-label">Match</span>
          <span className="header-value">#{matchNumber || 0}</span>
        </div>

        {/* Phase Badge */}
        <div className={`phase-badge phase-${gamePhase}`}>
          <span>{phaseInfo.emoji}</span>
          <span>{phaseInfo.label}</span>
          {gamePhase === 'betting' && bettingCountdown > 0 && (
            <span className="countdown">{bettingCountdown}s</span>
          )}
          {gamePhase === 'playing' && gameState && (
            <span className="phase-detail">{gameState.phase}</span>
          )}
        </div>

        {/* Round */}
        <div className="header-item">
          <span className="header-label">Round</span>
          <span className="header-value">
            {gameState ? `${gameState.round}/${gameState.maxRounds}` : '0/60'}
          </span>
        </div>

        {/* Score */}
        <div className="header-item">
          <span className="header-label">Score</span>
          <span className="header-value score-value">
            {gameState?.score ?? 0}
          </span>
        </div>

        {/* Lives */}
        <div className="header-item">
          <span className="header-label">Lives</span>
          <span className="header-value lives-value">
            {gameState ? '❤️'.repeat(Math.max(0, gameState.lives)) + '🖤'.repeat(Math.max(0, (gameState.maxLives || 3) - gameState.lives)) : '❤️❤️❤️'}
          </span>
        </div>

        {/* Threshold */}
        <div className="header-item">
          <span className="header-label">Threshold</span>
          <span className="header-value threshold-value">{threshold}</span>
        </div>

        {/* Streak */}
        <div className="header-item">
          <span className="header-label">Streak</span>
          <span className="header-value">{gameState?.streak ?? 0} 🔥</span>
        </div>
      </div>

      {/* Game Over Banner */}
      {gameOverData && (
        <div className={`game-over-banner ${gameOverData.result === 'OVER' ? 'over-won' : 'under-won'}`}>
          <span className="game-over-title">
            {gameOverData.won ? '🏆 SURVIVED!' : '💀 GAME OVER'}
          </span>
          <span>
            Score: <strong>{gameOverData.score}</strong> | 
            Threshold: <strong>{gameOverData.threshold}</strong> | 
            Result: <strong className={`result-${gameOverData.result.toLowerCase()}`}>{gameOverData.result}</strong>
          </span>
        </div>
      )}
    </div>
  );
}
