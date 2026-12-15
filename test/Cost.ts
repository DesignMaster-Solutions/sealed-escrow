import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

const SHARE = 900_000_000n;
const FEE = 100_000_000n;
const DAY = 86_400n;
// Per-transaction HCU caps of the FHEVM host (LocalHostBootstrap.sol in @fhevm/host-contracts-cleartext).
const MAX_HCU_PER_TX = 20_000_000;
const MAX_HCU_DEPTH_PER_TX = 5_000_000;

type Row = { step: string; openGas: bigint; sealedGas: bigint; hcu: number; depth: number };

void describe('Cost of keeping the amounts sealed', async function () {
  const { fhevm, viem } = await network.create();
  const [client, freelancer, agency] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();
  const testClient = await viem.getTestClient();
  const now = async () => (await publicClient.getBlock()).timestamp;
  const gas = async (hash: `0x${string}`) => (await publicClient.waitForTransactionReceipt({ hash })).gasUsed;
  const hcu = async (hash: `0x${string}`) => fhevm.computeTransactionHCU(hash);

  async function openBoth() {
    const plain = await viem.deployContract('PlainUSDMock');
    const open = await viem.deployContract('OpenEscrow', [plain.address]);
    await plain.write.mint([client.account.address, SHARE + FEE]);
    await plain.write.approve([open.address, SHARE + FEE]);

    const conf = await viem.deployContract('ConfidentialUSDMock');
    const sealed = await viem.deployContract('SealedEscrow', [conf.address]);
    await conf.write.mint([client.account.address, SHARE + FEE]);
    await conf.write.setOperator([sealed.address, Number((await now()) + 30n * DAY)]);
    const enc = (value: bigint) =>
      fhevm.helpers.encryptUint64({ value, contractAddress: sealed.address, userAddress: client.account.address });
    const [s, f] = [await enc(SHARE), await enc(FEE)];
    const deadline = (await now()) + 7n * DAY;

    const openTx = await open.write.open([
      freelancer.account.address,
      agency.account.address,
      deadline,
      3n * DAY,
      SHARE,
      FEE,
    ]);
    const sealedTx = await sealed.write.open([
      freelancer.account.address,
      agency.account.address,
      deadline,
      3n * DAY,
      s.externalEuint64,
      s.inputProof,
      f.externalEuint64,
      f.inputProof,
    ]);
    return { open, sealed, openTx, sealedTx };
  }

  async function row(step: string, openTx: `0x${string}`, sealedTx: `0x${string}`): Promise<Row> {
    const h = await hcu(sealedTx);
    return { step, openGas: await gas(openTx), sealedGas: await gas(sealedTx), hcu: h.globalHCU, depth: h.maxHCUDepth };
  }

  void it('every step fits the per-transaction HCU caps, and the report is written', async function () {
    const rows: Row[] = [];
    const a = await openBoth();
    rows.push(await row('open (deposit share + fee)', a.openTx, a.sealedTx));
    rows.push(
      await row(
        'deliver (link, no money)',
        await a.open.write.deliver([1n, 'https://example.com/d'], { account: freelancer.account }),
        await a.sealed.write.deliver([1n, 'https://example.com/d'], { account: freelancer.account }),
      ),
    );
    rows.push(
      await row('release (pay both lines)', await a.open.write.release([1n]), await a.sealed.write.release([1n])),
    );

    const b = await openBoth();
    await testClient.increaseTime({ seconds: Number(8n * DAY) });
    await testClient.mine({ blocks: 1 });
    rows.push(
      await row('refund (deadline passed)', await b.open.write.refund([1n]), await b.sealed.write.refund([1n])),
    );

    for (const r of rows) {
      assert.ok(r.hcu <= MAX_HCU_PER_TX, `${r.step}: ${String(r.hcu)} HCU over the per-tx cap`);
      assert.ok(r.depth <= MAX_HCU_DEPTH_PER_TX, `${r.step}: depth ${String(r.depth)} over the per-tx cap`);
    }
    assert.equal(rows[1].hcu, 0); // deliver touches no ciphertext

    const total = (k: 'openGas' | 'sealedGas') => rows.slice(0, 3).reduce((n, r) => n + r[k], 0n);
    const lines = [
      '| Step | Open escrow gas | Sealed escrow gas | x | Sealed HCU (cap 20,000,000) | HCU depth (cap 5,000,000) |',
      '|---|---:|---:|---:|---:|---:|',
      ...rows.map(
        (r) =>
          `| ${r.step} | ${String(r.openGas)} | ${String(r.sealedGas)} | ${(Number(r.sealedGas) / Number(r.openGas)).toFixed(1)} | ${String(r.hcu)} | ${String(r.depth)} |`,
      ),
      `| happy path (open + deliver + release) | ${String(total('openGas'))} | ${String(total('sealedGas'))} | ${(Number(total('sealedGas')) / Number(total('openGas'))).toFixed(1)} | | |`,
    ];
    writeFileSync('docs/cost.md', `${lines.join('\n')}\n`);
    console.log(lines.join('\n'));
  });
});
