require("@nomicfoundation/hardhat-toolbox");

// Load .env from parent dir (vps/.env) if present
try { require('dotenv').config({ path: '../vps/.env' }); } catch {}

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.20",
    settings: {
      optimizer: { enabled: true, runs: 200 },
    },
  },
  networks: {
    monadTestnet: {
      url: process.env.RPC_URL || "https://testnet-rpc.monad.xyz",
      chainId: 10143,
      accounts: process.env.OPERATOR_PRIVATE_KEY
        ? [process.env.OPERATOR_PRIVATE_KEY]
        : [],
    },
  },
  paths: {
    sources: "./src",      // contracts in src/ subfolder
    artifacts: "./artifacts",
    cache: "./cache",
    tests: "./test",
  },
};
