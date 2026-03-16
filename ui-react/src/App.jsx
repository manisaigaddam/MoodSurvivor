import { useState, useEffect, useRef } from 'react';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { io } from 'socket.io-client';
import GameGrid from './components/GameGrid';
import AgentPanel from './components/AgentPanel';
import BettingPanel from './components/BettingPanel';
import EventLog from './components/EventLog';
import GameHeader from './components/GameHeader';
import GameHistory from './components/GameHistory';
import MoodMusic from './components/MoodMusic';
import './App.css';

// VPS server URL — change to your VPS IP/domain in production
const SERVER_URL = import.meta.env.VITE_SERVER_URL || 'http://localhost:3000';

function App() {
  const [socket, setSocket] = useState(null);
  const [connected, setConnected] = useState(false);
  const [gamePhase, setGamePhase] = useState('idle');
  const [gameState, setGameState] = useState(null);
  const [agentInfo, setAgentInfo] = useState(null);
  const [agentThought, setAgentThought] = useState(null);
  const [contractInfo, setContractInfo] = useState(null);
  const [events, setEvents] = useState([]);
  const [gameOverData, setGameOverData] = useState(null);
  const [bettingCountdown, setBettingCountdown] = useState(0);
  const [bettingUpdate, setBettingUpdate] = useState(null);
  const [gameHistory, setGameHistory] = useState([]);
  const [matchNumber, setMatchNumber] = useState(0);
  const [gameIdBytes, setGameIdBytes] = useState(null);
  const [threshold, setThreshold] = useState(30);

  const eventsRef = useRef([]);

  // Connect to VPS Socket.IO
  useEffect(() => {
    const s = io(SERVER_URL, { transports: ['websocket', 'polling'] });

    s.on('connect', () => {
      setConnected(true);
      console.log('Connected to MoodSurvivor server');
    });

    s.on('disconnect', () => {
      setConnected(false);
    });

    s.on('gamePhase', (data) => {
      setGamePhase(data.phase);
      setMatchNumber(data.matchNumber || 0);
      if (data.gameIdBytes) setGameIdBytes(data.gameIdBytes);
      if (data.threshold) setThreshold(data.threshold);
      if (data.agentInfo) setAgentInfo(data.agentInfo);
      if (data.phase === 'betting') {
        setGameOverData(null);
        setBettingCountdown(data.timeLeft || 30);
      }
    });

    s.on('gameState', (data) => {
      setGameState(data);
      if (data.agentInfo) setAgentInfo(data.agentInfo);
    });

    s.on('agentInfo', (data) => {
      setAgentInfo(data);
    });

    s.on('agentThought', (data) => {
      setAgentThought(data);
    });

    s.on('contractInfo', (data) => {
      setContractInfo(data);
    });

    s.on('gameEvent', (event) => {
      const newEvent = { ...event, id: Date.now() + Math.random(), timestamp: Date.now() };
      eventsRef.current = [newEvent, ...eventsRef.current].slice(0, 50);
      setEvents([...eventsRef.current]);
    });

    s.on('gameOver', (data) => {
      setGameOverData(data);
    });

    s.on('bettingCountdown', (data) => {
      setBettingCountdown(data.timeLeft);
    });

    s.on('bettingUpdate', (data) => {
      setBettingUpdate(data);
    });

    s.on('gameHistory', (data) => {
      setGameHistory(data);
    });

    setSocket(s);

    return () => {
      s.disconnect();
    };
  }, []);

  return (
    <div className="app">
      {/* Top Bar */}
      <header className="top-bar">
        <div className="top-bar-left">
          <h1 className="logo">
            <span className="logo-icon">🎮</span>
            <span className="logo-text">MoodSurvivor</span>
            <span className="logo-sub">Sensor Grid Survivor</span>
          </h1>
          <div className={`connection-dot ${connected ? 'connected' : 'disconnected'}`} />
        </div>
        <div className="top-bar-right">
          <ConnectButton showBalance={true} chainStatus="icon" accountStatus="address" />
        </div>
      </header>

      {/* Game Header - Phase, Round, Score */}
      <GameHeader
        gamePhase={gamePhase}
        gameState={gameState}
        matchNumber={matchNumber}
        threshold={threshold}
        bettingCountdown={bettingCountdown}
        gameOverData={gameOverData}
      />

      {/* Main Layout */}
      <main className="main-layout">
        {/* Left Column: Agent + Events */}
        <aside className="sidebar-left">
          <AgentPanel agentInfo={agentInfo} agentThought={agentThought} gamePhase={gamePhase} />
          <EventLog events={events} />
        </aside>

        {/* Center: Game Grid */}
        <section className="center-panel">
          <GameGrid
            gameState={gameState}
            gamePhase={gamePhase}
            gameOverData={gameOverData}
            bettingCountdown={bettingCountdown}
          />
          <MoodMusic agentInfo={agentInfo} gamePhase={gamePhase} />
        </section>

        {/* Right Column: Betting + History */}
        <aside className="sidebar-right">
          <BettingPanel
            gamePhase={gamePhase}
            gameState={gameState}
            contractInfo={contractInfo}
            gameIdBytes={gameIdBytes}
            threshold={threshold}
            bettingUpdate={bettingUpdate}
            bettingCountdown={bettingCountdown}
            socket={socket}
          />
          <GameHistory history={gameHistory} />
        </aside>
      </main>
    </div>
  );
}

export default App;
