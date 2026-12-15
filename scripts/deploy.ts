// Deploys the confidential token mock and SealedEscrow, then records the addresses.
// Local:  npx hardhat run scripts/deploy.ts
// BSC testnet (chain 97): BSC_TESTNET_PRIVATE_KEY=0x... npx hardhat run scripts/deploy.ts --network bscTestnet
import { mkdirSync, writeFileSync } from 'node:fs';
import { network } from 'hardhat';
import { formatEther } from 'viem';

const { viem } = await network.create();
const publicClient = await viem.getPublicClient();
const [deployer] = await viem.getWalletClients();
const chainId = await publicClient.getChainId();
const balance = await publicClient.getBalance({ address: deployer.account.address });

if (balance === 0n) {
  // The official BSC testnet faucet only pays addresses that hold 0.002 BNB on mainnet.
  console.error(`deployer ${deployer.account.address} has 0 native balance on chain ${chainId}; fund it first`);
  process.exit(2);
}

const token = await viem.deployContract('ConfidentialUSDMock');
const escrow = await viem.deployContract('SealedEscrow', [token.address]);
const record = {
  chainId,
  deployer: deployer.account.address,
  ConfidentialUSDMock: token.address,
  SealedEscrow: escrow.address,
  spent: formatEther(balance - (await publicClient.getBalance({ address: deployer.account.address }))),
};
mkdirSync('deployments', { recursive: true });
writeFileSync(`deployments/${chainId}.json`, JSON.stringify(record, null, 2) + '\n');
console.log(JSON.stringify(record, null, 2));
