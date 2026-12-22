// Deploys SealedEscrow against the official Zama cUSDCMock on BSC testnet (chain 97),
// or deploys ConfidentialUSDMock + SealedEscrow locally, then records the addresses.
// Local:  npx hardhat run scripts/deploy.ts
// BSC testnet (chain 97): BSC_TESTNET_PRIVATE_KEY=0x... npx hardhat run scripts/deploy.ts --network bscTestnet
import { mkdirSync, writeFileSync } from 'node:fs';
import { network } from 'hardhat';
import { encodeDeployData, formatEther, getContractAddress, keccak256, toBytes } from 'viem';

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
// Official Zama track confidential token (ERC-7984 proxy) listed on HackQuest for BSC testnet.
const OFFICIAL_TOKEN: Record<number, `0x${string}`> = {
  97: '0xbD875FBC6048461f703691793049Da082CeF9e78',
};
const EIP1967_IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc' as const;
const REQUIRED_TOKEN_SIGS = [
  'confidentialTransfer(address,bytes32)',
  'confidentialTransferFrom(address,address,bytes32)',
  'setOperator(address,uint48)',
];
const TOKEN_META_ABI = [
  { name: 'symbol', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { name: 'decimals', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
] as const;

for (const [name, address] of Object.entries(ZAMA[chainId] ?? {})) {
  const code = await publicClient.getCode({ address });
  if (!code || code === '0x') {
    console.error(`Zama ${name} ${address} has no code on chain ${chainId}; FHE calls would revert`);
    process.exit(3);
  }
  console.log(`Zama ${name} ${address}: live (${(code.length - 2) / 2} bytes)`);
}

const existingToken = (process.env.TOKEN_ADDRESS as `0x${string}` | undefined) ?? OFFICIAL_TOKEN[chainId];
if (existingToken) {
  const proxyCode = await publicClient.getCode({ address: existingToken });
  if (!proxyCode || proxyCode === '0x') {
    console.error(`token ${existingToken} has no code on chain ${chainId}`);
    process.exit(4);
  }
  const implSlot = await publicClient.getStorageAt({ address: existingToken, slot: EIP1967_IMPL_SLOT });
  const implAddress = implSlot && !/^0x0+$/.test(implSlot) ? (`0x${implSlot.slice(-40)}` as `0x${string}`) : null;
  const targetCode = implAddress ? ((await publicClient.getCode({ address: implAddress })) ?? '') : proxyCode;
  const missing = REQUIRED_TOKEN_SIGS.filter((sig) => !targetCode.includes(keccak256(toBytes(sig)).slice(2, 10)));
  if (missing.length > 0) {
    console.error(`token ${existingToken} is missing ERC-7984 selectors: ${missing.join(', ')}`);
    process.exit(4);
  }
  const [symbol, decimals] = await Promise.all([
    publicClient.readContract({ address: existingToken, abi: TOKEN_META_ABI, functionName: 'symbol' }),
    publicClient.readContract({ address: existingToken, abi: TOKEN_META_ABI, functionName: 'decimals' }),
  ]);
  console.log(
    `token ${symbol} (${decimals} dec) ${existingToken}: live${implAddress ? `, impl ${implAddress} (${(targetCode.length - 2) / 2} bytes)` : ''}, ERC-7984 selectors ok`,
  );
}

// Price the deployment(s) before sending anything, so a small faucet drip is enough or we say how much is missing.
const escrowArtifact = await import('../artifacts/contracts/SealedEscrow.sol/SealedEscrow.json', {
  with: { type: 'json' },
});
let tokenAddress: `0x${string}`;
let gas: bigint;
if (existingToken) {
  tokenAddress = existingToken;
  gas = await publicClient.estimateGas({
    account: deployer.account.address,
    data: encodeDeployData({
      abi: escrowArtifact.default.abi,
      bytecode: escrowArtifact.default.bytecode as `0x${string}`,
      args: [tokenAddress],
    }),
  });
} else {
  const tokenArtifact = await import('../artifacts/contracts/ConfidentialUSDMock.sol/ConfidentialUSDMock.json', {
    with: { type: 'json' },
  });
  const nonce = await publicClient.getTransactionCount({ address: deployer.account.address });
  tokenAddress = getContractAddress({ from: deployer.account.address, nonce: BigInt(nonce) });
  gas =
    (await publicClient.estimateGas({
      account: deployer.account.address,
      data: encodeDeployData({
        abi: tokenArtifact.default.abi,
        bytecode: tokenArtifact.default.bytecode as `0x${string}`,
      }),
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
}
const gasPrice = await publicClient.getGasPrice();
const need = (gas * gasPrice * 12n) / 10n; // 20% headroom
console.log(
  `deploy needs ~${gas} gas at ${gasPrice} wei = ${formatEther(need)} native (with 20% headroom); have ${formatEther(balance)}`,
);
if (balance < need) {
  // The official BSC testnet faucet only pays addresses that hold 0.002 BNB on mainnet.
  console.error(
    `deployer ${deployer.account.address} is short by ${formatEther(need - balance)} on chain ${chainId}; fund it first`,
  );
  process.exit(2);
}

const deployedToken = existingToken ? null : await viem.deployContract('ConfidentialUSDMock');
const finalToken = deployedToken ? deployedToken.address : tokenAddress;
const escrow = await viem.deployContract('SealedEscrow', [finalToken]);
const record = {
  chainId,
  deployer: deployer.account.address,
  token: finalToken,
  tokenSource: existingToken ? 'existing' : 'ConfidentialUSDMock',
  SealedEscrow: escrow.address,
  spent: formatEther(balance - (await publicClient.getBalance({ address: deployer.account.address }))),
};
// docs/ is what GitHub Pages serves: the web app reads the addresses from here.
mkdirSync('docs/deployments', { recursive: true });
writeFileSync(`docs/deployments/${chainId}.json`, JSON.stringify(record, null, 2) + '\n');
console.log(JSON.stringify(record, null, 2));
