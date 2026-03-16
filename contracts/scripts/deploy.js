/**
 * Deploy the MoodSurvivor betting contract to Monad testnet.
 *
 * Usage:
 *   cd contracts
 *   npx hardhat compile
 *   npx hardhat run scripts/deploy.js --network monadTestnet
 *
 * Env vars (in ../vps/.env or exported):
 *   OPERATOR_PRIVATE_KEY  — Deployer & operator wallet private key
 *   TREASURY_ADDRESS      — Treasury wallet address (receives 10%)
 *   RPC_URL               — Monad testnet RPC (default: https://testnet-rpc.monad.xyz)
 *
 * After deploy:
 *   1. Copy the printed contract address
 *   2. Paste into ../vps/.env as BETTING_CONTRACT=0x...
 *   3. Copy artifacts/AgentArenaBetting.sol/AgentArenaBetting.json → ../vps/ as MoodSurvivorBetting.json (ABI)
 */
const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deploying with account:", deployer.address);
  console.log("Account balance:", ethers.formatEther(await ethers.provider.getBalance(deployer.address)), "MON");

  // Treasury = deployer if not set (can change later via setTreasury())
  const treasuryAddress = process.env.TREASURY_ADDRESS || deployer.address;
  const operatorAddress = deployer.address; // Deployer is also operator

  console.log("\nDeploying MoodSurvivor betting contract...");
  console.log("  Treasury:", treasuryAddress);
  console.log("  Operator:", operatorAddress);

  const Factory = await ethers.getContractFactory("AgentArenaBetting");
  const contract = await Factory.deploy(treasuryAddress, operatorAddress);
  await contract.waitForDeployment();

  const address = await contract.getAddress();
  console.log("\n✅ MoodSurvivor betting contract deployed to:", address);
  console.log("\n📋 Next steps:");
  console.log(`   1. Set BETTING_CONTRACT=${address} in ../vps/.env`);
  console.log("   2. Copy ABI to VPS:");
  console.log("      cp artifacts/AgentArenaBetting.sol/AgentArenaBetting.json ../vps/MoodSurvivorBetting.json");

  // Auto-copy ABI to vps/ folder
  const artifactPath = path.join(__dirname, "..", "artifacts", "AgentArenaBetting.sol", "AgentArenaBetting.json");
  const destPath = path.join(__dirname, "..", "..", "vps", "MoodSurvivorBetting.json");
  try {
    if (fs.existsSync(artifactPath)) {
      const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf-8"));
      // Save just the ABI (smaller file)
      fs.writeFileSync(destPath, JSON.stringify(artifact.abi, null, 2));
      console.log("\n   ✅ ABI auto-copied to ../vps/MoodSurvivorBetting.json");
    }
  } catch (err) {
    console.log("\n   ⚠️  Could not auto-copy ABI:", err.message);
  }

  // Save deployment info
  const deployInfo = {
    contract: "MoodSurvivorBetting",
    address,
    network: "monad-testnet",
    chainId: 10143,
    deployer: deployer.address,
    treasury: treasuryAddress,
    operator: operatorAddress,
    timestamp: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(__dirname, "..", "deployment.json"),
    JSON.stringify(deployInfo, null, 2)
  );
  console.log("   ✅ Deployment info saved to deployment.json");
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
