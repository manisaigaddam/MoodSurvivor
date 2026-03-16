import { useState, useEffect } from 'react';
import { useAccount, useWriteContract, useWaitForTransactionReceipt, useReadContract } from 'wagmi';
import { parseEther, formatEther } from 'viem';
import './BettingPanel.css';

// Minimal ABI for the betting contract
const BETTING_ABI = [
  {
    name: 'placeBet',
    type: 'function',
    stateMutability: 'payable',
    inputs: [
      { name: 'gameId', type: 'bytes32' },
      { name: 'isOver', type: 'bool' },
    ],
    outputs: [],
  },
  {
    name: 'claim',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'gameId', type: 'bytes32' }],
    outputs: [],
  },
  {
    name: 'getGame',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: 'gameId', type: 'bytes32' }],
    outputs: [
      { name: 'status', type: 'uint8' },
      { name: 'threshold', type: 'uint256' },
      { name: 'result', type: 'bool' },
      { name: 'actualScore', type: 'uint256' },
      { name: 'overPool', type: 'uint256' },
      { name: 'underPool', type: 'uint256' },
    ],
  },
  {
    name: 'getClaimable',
    type: 'function',
    stateMutability: 'view',
    inputs: [
      { name: 'gameId', type: 'bytes32' },
      { name: 'bettor', type: 'address' },
    ],
    outputs: [{ name: '', type: 'uint256' }],
  },
];

export default function BettingPanel({
  gamePhase, gameState, contractInfo, gameIdBytes, threshold,
  bettingUpdate, bettingCountdown, socket,
}) {
  const { address, isConnected } = useAccount();
  const [betAmount, setBetAmount] = useState('0.01');
  const [betSide, setBetSide] = useState('OVER');
  const [txStatus, setTxStatus] = useState('');

  const contractAddress = contractInfo?.address;
  const isBettingOpen = gamePhase === 'betting';

  // Write contract hook for placing bet
  const { writeContract, data: txHash, isPending, error: writeError } = useWriteContract();

  // Wait for tx receipt
  const { isLoading: isConfirming, isSuccess: isConfirmed } = useWaitForTransactionReceipt({ hash: txHash });

  // Read on-chain pools
  const { data: gameData } = useReadContract({
    address: contractAddress,
    abi: BETTING_ABI,
    functionName: 'getGame',
    args: gameIdBytes ? [gameIdBytes] : undefined,
    query: { enabled: !!contractAddress && !!gameIdBytes, refetchInterval: 5000 },
  });

  const overPool = gameData ? formatEther(gameData[4]) : bettingUpdate?.overPool || '0';
  const underPool = gameData ? formatEther(gameData[5]) : bettingUpdate?.underPool || '0';
  const totalPool = parseFloat(overPool) + parseFloat(underPool);

  // Handle bet placement
  const handlePlaceBet = () => {
    if (!isConnected || !contractAddress || !gameIdBytes) {
      setTxStatus('Connect wallet first!');
      return;
    }
    if (!betAmount || parseFloat(betAmount) <= 0) {
      setTxStatus('Enter a valid amount!');
      return;
    }

    setTxStatus('');

    writeContract({
      address: contractAddress,
      abi: BETTING_ABI,
      functionName: 'placeBet',
      args: [gameIdBytes, betSide === 'OVER'],
      value: parseEther(betAmount),
    });
  };

  // Notify server of bet placement (for UI updates to other viewers)
  useEffect(() => {
    if (isConfirmed && socket) {
      socket.emit('betPlaced', {
        bettor: address,
        side: betSide,
        amount: betAmount,
        txHash,
      });
      setTxStatus(`✅ Bet placed! ${betAmount} MON on ${betSide}`);
    }
  }, [isConfirmed]);

  useEffect(() => {
    if (writeError) {
      setTxStatus(`❌ ${writeError.shortMessage || writeError.message}`);
    }
  }, [writeError]);

  return (
    <div className="card betting-panel">
      <div className="card-title">💰 Prediction Market</div>

      {/* Contract Info */}
      {contractInfo?.blockchainReady ? (
        <div className="contract-badge connected-badge">
          ⛓️ Monad Testnet
        </div>
      ) : (
        <div className="contract-badge demo-badge">
          ⚠️ Demo Mode (no contract)
        </div>
      )}

      {/* Threshold */}
      <div className="bet-threshold">
        Will the agent score <strong>OVER</strong> or <strong>UNDER</strong> <span className="threshold-num">{threshold}</span>?
      </div>

      {/* Pool Display */}
      <div className="pools">
        <div className={`pool-card pool-over ${betSide === 'OVER' ? 'selected' : ''}`} onClick={() => setBetSide('OVER')}>
          <div className="pool-label">📈 OVER</div>
          <div className="pool-amount">{parseFloat(overPool).toFixed(4)} MON</div>
          <div className="pool-pct">
            {totalPool > 0 ? `${((parseFloat(overPool) / totalPool) * 100).toFixed(0)}%` : '50%'}
          </div>
        </div>
        <div className={`pool-card pool-under ${betSide === 'UNDER' ? 'selected' : ''}`} onClick={() => setBetSide('UNDER')}>
          <div className="pool-label">📉 UNDER</div>
          <div className="pool-amount">{parseFloat(underPool).toFixed(4)} MON</div>
          <div className="pool-pct">
            {totalPool > 0 ? `${((parseFloat(underPool) / totalPool) * 100).toFixed(0)}%` : '50%'}
          </div>
        </div>
      </div>

      {/* Total Pool */}
      <div className="total-pool">
        Total Pool: <strong>{totalPool.toFixed(4)} MON</strong>
      </div>

      {/* Bet Input */}
      <div className="bet-input-group">
        <input
          type="number"
          className="bet-input"
          value={betAmount}
          onChange={(e) => setBetAmount(e.target.value)}
          placeholder="0.01"
          step="0.01"
          min="0"
          disabled={!isBettingOpen}
        />
        <span className="bet-currency">MON</span>
      </div>

      {/* Quick amounts */}
      <div className="quick-amounts">
        {['0.01', '0.05', '0.1', '0.5'].map((amt) => (
          <button
            key={amt}
            className="quick-btn"
            onClick={() => setBetAmount(amt)}
            disabled={!isBettingOpen}
          >
            {amt}
          </button>
        ))}
      </div>

      {/* Place Bet Button */}
      <button
        className={`bet-button ${betSide === 'OVER' ? 'bet-over' : 'bet-under'}`}
        onClick={handlePlaceBet}
        disabled={!isBettingOpen || !isConnected || isPending || isConfirming}
      >
        {!isConnected
          ? '🔌 Connect Wallet'
          : !isBettingOpen
            ? gamePhase === 'playing' ? '🔒 Betting Closed' : '⏳ Wait for betting phase'
            : isPending
              ? '⏳ Confirm in wallet...'
              : isConfirming
                ? '⏳ Confirming...'
                : `Bet ${betAmount} MON on ${betSide}`}
      </button>

      {/* Status */}
      {txStatus && <div className="tx-status">{txStatus}</div>}

      {/* Payout info */}
      <div className="payout-info">
        <span>90% → Winners</span>
        <span>10% → Treasury</span>
      </div>
    </div>
  );
}
