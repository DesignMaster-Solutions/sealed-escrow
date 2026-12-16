// Deploys the confidential token mock and SealedEscrow, then records the addresses.
// Local:  npx hardhat run scripts/deploy.ts
// BSC testnet (chain 97): BSC_TESTNET_PRIVATE_KEY=0x... npx hardhat run scripts/deploy.ts --network bscTestnet
import { mkdirSync, writeFileSync } from 'node:fs';
import { network } from 'hardhat';
import { encodeDeployData, formatEther, getContractAddress } from 'viem';

const { viem } = await network.create();
const publicClient = await viem.getPublicClient();
const [deployer] = await viem.getWalletClients();
const chainId = await publicClient.getChainId();
const balance = await publicClient.getBalance({ address: deployer.account.address });

// Zama coprocessor contracts from @fhevm/solidity ZamaConfig (_getBscTestnetConfig). A chain
// without them would revert inside the first FHE call, after the deploy already spent gas.
const ZAMA: Record<number, Record<string, `0x${string}`>> = {
  97: {
    ACL: '0x9Adac873Ae2f737AF011f0778305Cff0B220ac36',
    Coprocessor: '0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08',
    KMSVerifier: '0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB',
  },
};
for (const [name, address] of Object.entries(ZAMA[chainId] ?? {})) {
  const code = await publicClient.getCode({ address });
  if (!code || code === '0x') {
    console.error(`Zama ${name} ${address} has no code on chain ${chainId}; FHE calls would revert`);
    process.exit(3);
  }
  console.log(`Zama ${name} ${address}: live (${(code.length - 2) / 2} bytes)`);
}

// Price both deployments before sending anything, so a small faucet drip is enough or we say how much is missing.
const tokenArtifact = await import('../artifacts/contracts/ConfidentialUSDMock.sol/ConfidentialUSDMock.json', {
  with: { type: 'json' },
});
const escrowArtifact = await import('../artifacts/contracts/SealedEscrow.sol/SealedEscrow.json', {
  with: { type: 'json' },
});
const nonce = await publicClient.getTransactionCount({ address: deployer.account.address });
const tokenAddress = getContractAddress({ from: deployer.account.address, nonce: BigInt(nonce) });
const gas =
  (await publicClient.estimateGas({
    account: deployer.account.address,
    data: encodeDeployData({ abi: tokenArtifact.default.abi, bytecode: tokenArtifact.default.bytecode as `0x${string}` }),
  })) +
  // shortcut: escrow is priced against the predicted token address; if estimating fails on a chain that checks the token, deploy the token first.
  (await publicClient.estimateGas({
    account: deployer.account.address,
    data: encodeDeployData({
      abi: escrowArtifact.default.abi,
      bytecode: escrowArtifact.default.bytecode as `0x${string}`,
      args: [tokenAddress],
    }),
  }));
const gasPrice = await publicClient.getGasPrice();
const need = (gas * gasPrice * 12n) / 10n; // 20% headroom
console.log(`deploy needs ~${gas} gas at ${gasPrice} wei = ${formatEther(need)} native (with 20% headroom); have ${formatEther(balance)}`);
if (balance < need) {
  // The official BSC testnet faucet only pays addresses that hold 0.002 BNB on mainnet.
  console.error(`deployer ${deployer.account.address} is short by ${formatEther(need - balance)} on chain ${chainId}; fund it first`);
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
