import { useState, useEffect, useRef } from 'react';
import './MoodMusic.css';

// Mood-based music configurations using Web Audio API oscillators
const MOOD_MUSIC = {
  HEATED: { freq: 440, type: 'sawtooth', bpm: 140, label: '🔥 Intense', color: '#ef4444' },
  CHILL:  { freq: 330, type: 'sine', bpm: 90, label: '😎 Chill', color: '#a855f7' },
  COLD:   { freq: 220, type: 'triangle', bpm: 60, label: '🥶 Slow', color: '#3b82f6' },
  HUMID:  { freq: 392, type: 'square', bpm: 120, label: '💧 Chaos', color: '#06b6d4' },
  DRY:    { freq: 349, type: 'sine', bpm: 100, label: '🏜️ Focus', color: '#f59e0b' },
  SLEEPY: { freq: 262, type: 'sine', bpm: 50, label: '😴 Ambient', color: '#8888aa' },
};

export default function MoodMusic({ agentInfo, gamePhase }) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [volume, setVolume] = useState(0.15);
  const audioCtxRef = useRef(null);
  const gainRef = useRef(null);
  const oscRef = useRef(null);
  const intervalRef = useRef(null);

  const mood = agentInfo?.mood || 'CHILL';
  const moodConfig = MOOD_MUSIC[mood] || MOOD_MUSIC.CHILL;

  const startMusic = () => {
    if (audioCtxRef.current) return;

    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    audioCtxRef.current = ctx;

    const gain = ctx.createGain();
    gain.gain.value = volume;
    gain.connect(ctx.destination);
    gainRef.current = gain;

    playMoodPattern(ctx, gain, moodConfig);
    setIsPlaying(true);
  };

  const stopMusic = () => {
    if (intervalRef.current) clearInterval(intervalRef.current);
    if (oscRef.current) {
      try { oscRef.current.stop(); } catch {}
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close();
    }
    audioCtxRef.current = null;
    gainRef.current = null;
    oscRef.current = null;
    setIsPlaying(false);
  };

  const playMoodPattern = (ctx, gain, config) => {
    // Clear existing pattern
    if (intervalRef.current) clearInterval(intervalRef.current);
    if (oscRef.current) {
      try { oscRef.current.stop(); } catch {}
    }

    // Create a base drone
    const osc = ctx.createOscillator();
    osc.type = config.type;
    osc.frequency.value = config.freq * 0.5; // One octave lower for drone
    osc.connect(gain);
    osc.start();
    oscRef.current = osc;

    // Rhythmic beeps on top
    const interval = (60 / config.bpm) * 1000;
    const pentatonic = [1, 1.125, 1.25, 1.5, 1.667]; // pentatonic scale ratios

    intervalRef.current = setInterval(() => {
      if (!ctx || ctx.state === 'closed') return;
      try {
        const noteOsc = ctx.createOscillator();
        const noteGain = ctx.createGain();
        noteOsc.type = 'sine';
        const ratio = pentatonic[Math.floor(Math.random() * pentatonic.length)];
        noteOsc.frequency.value = config.freq * ratio;
        noteGain.gain.setValueAtTime(volume * 0.5, ctx.currentTime);
        noteGain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
        noteOsc.connect(noteGain);
        noteGain.connect(ctx.destination);
        noteOsc.start();
        noteOsc.stop(ctx.currentTime + 0.3);
      } catch {}
    }, interval);
  };

  // Update mood when it changes
  useEffect(() => {
    if (isPlaying && audioCtxRef.current && gainRef.current) {
      playMoodPattern(audioCtxRef.current, gainRef.current, moodConfig);
    }
  }, [mood]);

  // Update volume
  useEffect(() => {
    if (gainRef.current) {
      gainRef.current.gain.value = volume;
    }
  }, [volume]);

  // Cleanup
  useEffect(() => {
    return () => stopMusic();
  }, []);

  return (
    <div className="mood-music">
      <div className="music-controls">
        <button
          className={`music-toggle ${isPlaying ? 'playing' : ''}`}
          onClick={isPlaying ? stopMusic : startMusic}
          style={{ '--mood-color': moodConfig.color }}
        >
          {isPlaying ? '🔊' : '🔇'} {moodConfig.label}
        </button>
        <input
          type="range"
          className="volume-slider"
          min="0"
          max="0.3"
          step="0.01"
          value={volume}
          onChange={(e) => setVolume(parseFloat(e.target.value))}
        />
      </div>
    </div>
  );
}
