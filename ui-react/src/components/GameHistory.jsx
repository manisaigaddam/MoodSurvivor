import './GameHistory.css';

export default function GameHistory({ history }) {
  if (!history || history.length === 0) {
    return (
      <div className="card game-history">
        <div className="card-title">📊 History</div>
        <p className="text-dim" style={{ fontSize: '0.8rem' }}>No games yet...</p>
      </div>
    );
  }

  return (
    <div className="card game-history">
      <div className="card-title">📊 History</div>
      <div className="history-list">
        {history.map((game, idx) => (
          <div key={game.gameId || idx} className="history-item">
            <div className="history-row">
              <span className="history-match">#{game.matchNumber}</span>
              <span className={`history-result result-${game.result?.toLowerCase()}`}>
                {game.result}
              </span>
              <span className="history-score">{game.score} pts</span>
            </div>
            <div className="history-details">
              <span>{game.mood}</span>
              <span>R{game.rounds}</span>
              <span>🔥{game.bestStreak || 0}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
