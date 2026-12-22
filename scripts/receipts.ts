// Measures a finished job from its BSC testnet receipts: gas and whether any amount is readable.
// HCU stays a local number: the FHEVM Hardhat plugin does not price transactions on chain 97.
// npx hardhat run scripts/receipts.ts --network bscTestnet   (read-only; writes docs/testnet-receipts.md)
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { network } from 'hardhat';

// Job 1, paid from the published page on Dec 22, 2026: 900 + 100 cUSDCMock.
const JOB = {
  open: '0x244a857b767e70ab4a203d0df231e759a28d4022569dc023e3db2da8988c22fe',
  deliver: '0xbfec6716b511f3e4aa23fed3966ea60b01012dad7a8859b7c1b92067d5f0e65f',
  release: '0x07c8884e3161882a43efe6ef151a9dff5b4c797ad0fc591262dd6ef496a91301',
} as const;
// Minting and wrapping the test USDC is an ordinary public transfer of 1,000: the scan must find it there.
const FUNDING = [
  '0xb9a562fdf2c0c70398d44ea04701aa073051a548d6984f0dc810d93ed04c0796',
  '0xdb9dc36d93e5f023e7da5d9732183da30c9b67687b48da97f314bc606946d21d',
] as const;
const AMOUNTS = [900_000_000n, 100_000_000n, 1_000_000_000n];

const { viem } = await network.create();
const publicClient = await viem.getPublicClient();
const { token, SealedEscrow } = JSON.parse(readFileSync('docs/deployments/97.json', 'utf8')) as Record<string, string>;
const ours = new Set([token, SealedEscrow].map((a) => a.toLowerCase()));

const read = async (hash: `0x${string}`) => {
  const [tx, receipt] = await Promise.all([
    publicClient.getTransaction({ hash }),
    publicClient.getTransactionReceipt({ hash }),
  ]);
  assert.equal(receipt.status, 'success');
  const bytes = (mine: boolean) =>
    receipt.logs
      .filter((l) => ours.has(l.address.toLowerCase()) === mine)
      .map((l) => [...l.topics, l.data].map((x) => x.slice(2)).join(''))
      .join('');
  return { gas: receipt.gasUsed, ours: bytes(true), rest: tx.input.slice(2) + bytes(false) };
};
const hits = (hay: string) => AMOUNTS.map((v) => hay.split(v.toString(16).padStart(64, '0')).length - 1);
const add = (rows: number[][]) => AMOUNTS.map((_, i) => rows.reduce((sum, r) => sum + r[i], 0));

const lines = ['| Step | Gas |', '| --- | ---: |'];
const seen = [];
for (const [step, hash] of Object.entries(JOB)) {
  const r = await read(hash);
  seen.push(r);
  lines.push(`| [${step}](https://testnet.bscscan.com/tx/${hash}) | ${String(r.gas)} |`);
}
const funding = await Promise.all(FUNDING.map(read));
const scan = {
  ours: add(seen.map((r) => hits(r.ours))),
  rest: add(seen.map((r) => hits(r.rest))),
  funding: add(funding.map((r) => hits(r.ours + r.rest))),
};
const size = (hay: string) => String(hay.length / 2);
lines.push(
  '',
  '| Public bytes scanned | Bytes | Found (900 / 100 / 1,000) |',
  '| --- | ---: | ---: |',
  `| Job: logs of the escrow and the token | ${size(seen.map((r) => r.ours).join(''))} | ${scan.ours.join(' / ')} |`,
  `| Job: calldata and Zama host logs | ${size(seen.map((r) => r.rest).join(''))} | ${scan.rest.join(' / ')} |`,
  `| Control: minting and wrapping the 1,000 | ${size(funding.map((r) => r.ours + r.rest).join(''))} | ${scan.funding.join(' / ')} |`,
);
console.log(lines.join('\n'));
assert.ok(scan.funding[2] > 0, 'the scan is blind: it missed the public funding');
assert.deepEqual([scan.ours, scan.rest].flat(), [0, 0, 0, 0, 0, 0], 'an amount is readable on chain');
writeFileSync('docs/testnet-receipts.md', `${lines.join('\n')}\n`);
