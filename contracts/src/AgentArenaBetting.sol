// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title AgentArenaBetting
 * @notice OVER/UNDER prediction market for MoodSurvivor on Monad.
 *         Users bet native MON on whether the AI agent's score will be
 *         OVER or UNDER a threshold. Pari-mutuel: 90% to winners, 10% to treasury.
 *
 * Architecture:
 *   - Operator (VPS server wallet) controls game lifecycle
 *   - Users place bets directly via MetaMask
 *   - After game, operator resolves + auto-distributes via claimFor()
 *   - Manual claim() as backup
 *
 * Deploy on Monad testnet (chainId 10143):
 *   constructor(treasuryAddress, operatorAddress)
 */
contract AgentArenaBetting {
    // ── Roles ─────────────────────────────────────────────────
    address public owner;
    address public treasury;
    address public operator;

    uint256 public constant WINNER_BPS = 9000;  // 90% to winners
    uint256 public constant TREASURY_BPS = 1000; // 10% to treasury
    uint256 public constant BPS = 10000;

    uint256 public minBet = 0.001 ether; // 0.001 MON

    // ── Game State ────────────────────────────────────────────
    enum GameStatus { None, Open, Closed, Resolved, Cancelled }

    struct GameInfo {
        GameStatus status;
        uint256 threshold;       // e.g. 30 score
        bool result;             // true = OVER won, false = UNDER won
        uint256 actualScore;     // agent's final score
        uint256 overPool;
        uint256 underPool;
        uint256 treasuryCut;     // amount already sent to treasury
    }

    // Storage
    mapping(bytes32 => GameInfo) public games;
    mapping(bytes32 => mapping(address => uint256)) public overBets;
    mapping(bytes32 => mapping(address => uint256)) public underBets;
    mapping(bytes32 => mapping(address => bool)) public claimed;
    mapping(bytes32 => address[]) private overBettors;
    mapping(bytes32 => address[]) private underBettors;

    // Track all game IDs for frontend listing
    bytes32[] public gameIds;

    // ── Events ────────────────────────────────────────────────
    event GameOpened(bytes32 indexed gameId, uint256 threshold);
    event BetPlaced(bytes32 indexed gameId, address indexed bettor, bool isOver, uint256 amount);
    event GameClosed(bytes32 indexed gameId);
    event GameResolved(bytes32 indexed gameId, bool result, uint256 actualScore, uint256 totalPool);
    event GameCancelled(bytes32 indexed gameId);
    event WinningsClaimed(bytes32 indexed gameId, address indexed bettor, uint256 payout);

    // ── Modifiers ─────────────────────────────────────────────
    modifier onlyOwner() {
        require(msg.sender == owner, "Not owner");
        _;
    }
    modifier onlyOperator() {
        require(msg.sender == operator, "Not operator");
        _;
    }

    // ── Constructor ───────────────────────────────────────────
    constructor(address _treasury, address _operator) {
        require(_treasury != address(0), "Zero treasury");
        require(_operator != address(0), "Zero operator");
        owner = msg.sender;
        treasury = _treasury;
        operator = _operator;
    }

    // ── Admin ─────────────────────────────────────────────────
    function setTreasury(address _t) external onlyOwner {
        require(_t != address(0)); treasury = _t;
    }
    function setOperator(address _o) external onlyOwner {
        require(_o != address(0)); operator = _o;
    }
    function setMinBet(uint256 _m) external onlyOwner {
        minBet = _m;
    }

    // ── Core: Open / Bet / Close / Resolve / Claim / Cancel ──

    /**
     * @notice Operator opens betting for a new game.
     */
    function openGame(bytes32 gameId, uint256 threshold) external onlyOperator {
        GameInfo storage g = games[gameId];
        require(g.status == GameStatus.None, "Game exists");
        g.status = GameStatus.Open;
        g.threshold = threshold;
        gameIds.push(gameId);
        emit GameOpened(gameId, threshold);
    }

    /**
     * @notice Place a bet. isOver=true → betting agent scores > threshold.
     */
    function placeBet(bytes32 gameId, bool isOver) external payable {
        GameInfo storage g = games[gameId];
        require(g.status == GameStatus.Open, "Not open");
        require(msg.value >= minBet, "Below min bet");

        if (isOver) {
            if (overBets[gameId][msg.sender] == 0) {
                overBettors[gameId].push(msg.sender);
            }
            overBets[gameId][msg.sender] += msg.value;
            g.overPool += msg.value;
        } else {
            if (underBets[gameId][msg.sender] == 0) {
                underBettors[gameId].push(msg.sender);
            }
            underBets[gameId][msg.sender] += msg.value;
            g.underPool += msg.value;
        }

        emit BetPlaced(gameId, msg.sender, isOver, msg.value);
    }

    /**
     * @notice Operator locks betting when game starts.
     */
    function closeGame(bytes32 gameId) external onlyOperator {
        GameInfo storage g = games[gameId];
        require(g.status == GameStatus.Open, "Not open");
        g.status = GameStatus.Closed;
        emit GameClosed(gameId);
    }

    /**
     * @notice Operator resolves game after it ends.
     * @param actualScore The agent's final score
     */
    function resolveGame(bytes32 gameId, uint256 actualScore) external onlyOperator {
        GameInfo storage g = games[gameId];
        require(g.status == GameStatus.Closed, "Not closed");

        g.status = GameStatus.Resolved;
        g.actualScore = actualScore;
        g.result = actualScore > g.threshold; // true = OVER won

        uint256 totalPool = g.overPool + g.underPool;

        // Send treasury cut
        if (totalPool > 0) {
            uint256 treasuryCut = (totalPool * TREASURY_BPS) / BPS;
            g.treasuryCut = treasuryCut;
            (bool ok, ) = treasury.call{value: treasuryCut}("");
            require(ok, "Treasury transfer failed");
        }

        emit GameResolved(gameId, g.result, actualScore, totalPool);
    }

    /**
     * @notice Winner claims their share of 90% pool (manual fallback).
     */
    function claim(bytes32 gameId) external {
        _doClaim(msg.sender, gameId);
    }

    /**
     * @notice Operator claims on behalf of a bettor (auto-distribute).
     *         Operator can settle winnings on behalf of a winner.
     */
    function claimFor(address bettor, bytes32 gameId) external onlyOperator {
        _doClaim(bettor, gameId);
    }

    /**
     * @dev Internal claim logic shared by claim() and claimFor().
     */
    function _doClaim(address bettor, bytes32 gameId) internal {
        GameInfo storage g = games[gameId];
        require(g.status == GameStatus.Resolved, "Not resolved");
        require(!claimed[gameId][bettor], "Already claimed");

        uint256 userBet;
        uint256 winnerPool;
        uint256 totalPool = g.overPool + g.underPool;

        if (g.result) {
            // OVER won
            userBet = overBets[gameId][bettor];
            winnerPool = g.overPool;
        } else {
            // UNDER won
            userBet = underBets[gameId][bettor];
            winnerPool = g.underPool;
        }

        require(userBet > 0, "No winning bet");
        claimed[gameId][bettor] = true;

        uint256 payoutPool = (totalPool * WINNER_BPS) / BPS;
        uint256 payout = (userBet * payoutPool) / winnerPool;

        (bool ok, ) = bettor.call{value: payout}("");
        require(ok, "Payout failed");

        emit WinningsClaimed(gameId, bettor, payout);
    }

    /**
     * @notice Operator cancels game → full refund.
     */
    function cancelGame(bytes32 gameId) external onlyOperator {
        GameInfo storage g = games[gameId];
        require(g.status == GameStatus.Open || g.status == GameStatus.Closed, "Cannot cancel");
        g.status = GameStatus.Cancelled;

        // Refund OVER bettors
        for (uint256 i = 0; i < overBettors[gameId].length; i++) {
            address b = overBettors[gameId][i];
            uint256 amt = overBets[gameId][b];
            if (amt > 0) {
                overBets[gameId][b] = 0;
                (bool ok, ) = b.call{value: amt}("");
                require(ok, "Refund failed");
            }
        }
        // Refund UNDER bettors
        for (uint256 i = 0; i < underBettors[gameId].length; i++) {
            address b = underBettors[gameId][i];
            uint256 amt = underBets[gameId][b];
            if (amt > 0) {
                underBets[gameId][b] = 0;
                (bool ok, ) = b.call{value: amt}("");
                require(ok, "Refund failed");
            }
        }

        emit GameCancelled(gameId);
    }

    // ── Views ─────────────────────────────────────────────────

    function getGame(bytes32 gameId) external view returns (
        GameStatus status,
        uint256 threshold,
        bool result,
        uint256 actualScore,
        uint256 overPool,
        uint256 underPool
    ) {
        GameInfo storage g = games[gameId];
        return (g.status, g.threshold, g.result, g.actualScore, g.overPool, g.underPool);
    }

    function getMyBets(bytes32 gameId, address bettor) external view returns (uint256 myOverBet, uint256 myUnderBet) {
        return (overBets[gameId][bettor], underBets[gameId][bettor]);
    }

    function getClaimable(bytes32 gameId, address bettor) external view returns (uint256) {
        GameInfo storage g = games[gameId];
        if (g.status != GameStatus.Resolved || claimed[gameId][bettor]) return 0;

        uint256 userBet;
        uint256 winnerPool;
        uint256 totalPool = g.overPool + g.underPool;

        if (g.result) {
            userBet = overBets[gameId][bettor];
            winnerPool = g.overPool;
        } else {
            userBet = underBets[gameId][bettor];
            winnerPool = g.underPool;
        }

        if (userBet == 0 || winnerPool == 0) return 0;
        uint256 payoutPool = (totalPool * WINNER_BPS) / BPS;
        return (userBet * payoutPool) / winnerPool;
    }

    function getOverBettors(bytes32 gameId) external view returns (address[] memory) {
        return overBettors[gameId];
    }

    function getUnderBettors(bytes32 gameId) external view returns (address[] memory) {
        return underBettors[gameId];
    }

    function getGameCount() external view returns (uint256) {
        return gameIds.length;
    }

    // ── Emergency ─────────────────────────────────────────────
    function withdrawStuck(address payable to) external onlyOwner {
        (bool ok, ) = to.call{value: address(this).balance}("");
        require(ok, "Withdraw failed");
    }

    receive() external payable {}
}
