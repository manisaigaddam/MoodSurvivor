import './EventLog.css';

export default function EventLog({ events }) {
  return (
    <div className="card event-log">
      <div className="card-title">📋 Events</div>
      <div className="events-list">
        {events.length === 0 ? (
          <p className="text-dim no-events">No events yet...</p>
        ) : (
          events.slice(0, 20).map((event) => (
            <div key={event.id} className={`event-item event-${event.type}`}>
              <span className="event-text">{event.text || event.type}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
