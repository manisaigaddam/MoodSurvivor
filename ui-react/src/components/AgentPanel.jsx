import './AgentPanel.css';

export default function AgentPanel({ agentInfo, agentThought, gamePhase }) {
  if (!agentInfo) {
    return (
      <div className="card agent-panel">
        <div className="card-title">🤖 Agent</div>
        <p className="text-dim">Waiting for agent data...</p>
      </div>
    );
  }

  const { mood, emoji, personality, sensor } = agentInfo;
  const p = personality || {};

  return (
    <div className="card agent-panel">
      <div className="card-title">🤖 Agent</div>

      {/* Mood Badge */}
      <div className="mood-badge">
        <span className="mood-emoji">{emoji || '❓'}</span>
        <div className="mood-info">
          <span className="mood-name">{mood || 'UNKNOWN'}</span>
          {sensor && (
            <span className="sensor-data">
              🌡️ {sensor.temperature}°C | 💧 {sensor.humidity}%
            </span>
          )}
        </div>
      </div>

      {/* Personality Bars */}
      <div className="personality-bars">
        <PersonalityBar label="Aggression" value={p.aggression} color="var(--danger)" emoji="⚔️" />
        <PersonalityBar label="Caution" value={p.caution} color="var(--blue)" emoji="🛡️" />
        <PersonalityBar label="Speed" value={p.speed} color="var(--success)" emoji="⚡" />
        <PersonalityBar label="Chaos" value={p.chaos} color="var(--warning)" emoji="🌀" />
        <PersonalityBar label="Laziness" value={p.laziness} color="var(--text-dim)" emoji="😴" />
      </div>

      {/* Agent Thought (when playing) */}
      {agentThought && gamePhase === 'playing' && (
        <div className="agent-thought">
          <div className="thought-label">💭 Thinking</div>
          <div className="thought-text">{agentThought.thought || 'Analyzing...'}</div>
          <div className="thought-move">
            Move: <strong>{agentThought.move || '?'}</strong>
          </div>
        </div>
      )}
    </div>
  );
}

function PersonalityBar({ label, value = 0, color, emoji }) {
  const percent = Math.round(value * 100);
  return (
    <div className="p-bar">
      <div className="p-bar-header">
        <span>{emoji} {label}</span>
        <span className="p-bar-value">{percent}%</span>
      </div>
      <div className="p-bar-track">
        <div
          className="p-bar-fill"
          style={{ width: `${percent}%`, background: color }}
        />
      </div>
    </div>
  );
}
