import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { decodeEventLog, type Abi } from 'viem';

const SHARE = 900_000_000n;
const FEE = 100_000_000n;
const DAY = 86_400n;

// What an outsider reads from a block explorer, split in two:
// - ours: the logs our contracts emit (escrow + token), which stay the same on any chain;
// - mock: calldata and the FHEVM host logs. On this local cleartext host the input proof and the executor log
//   carry the plaintext by design (@fhevm/host-contracts-cleartext); on BSC testnet they carry ciphertext, so that
//   column only means something when the same scan runs on testnet receipts.
type Hits = { share: number; fee: number; total: number };
type Shown = { step: string; contract: string; event: string; args: Record<string, string> };
type Seen = { tx: number; ourBytes: number; ours: Hits; mock: Hits; events: Shown[] };

const word = (v: bigint) => v.toString(16).padStart(64, '0');
const count = (hay: string, needle: string) => hay.split(needle).length - 1;
const hits = (blob: string): Hits => ({
  share: count(blob, word(SHARE)),
  fee: count(blob, word(FEE)),
  total: count(blob, word(SHARE + FEE)),
});

void describe('Public view: what the chain shows an outsider', async function () {
  const { fhevm, viem } = await network.create();
  const [client, freelancer, agency] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();
  const now = async () => (await publicClient.getBlock()).timestamp;

  // Our contracts' logs decoded as an explorer would show them, for the demo page (docs/index.html).
  async function seen(
    hashes: `0x${string}`[],
    ourContracts: { name: string; address: string; abi: Abi }[],
  ): Promise<Seen> {
    const mine = new Map(ourContracts.map((c) => [c.address.toLowerCase(), c]));
    const steps = ['open', 'deliver', 'release'];
    const events: Shown[] = [];
    let ours = '';
    let mock = '';
    for (const [i, hash] of hashes.entries()) {
      const tx = await publicClient.getTransaction({ hash });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      mock += tx.input.slice(2);
      for (const log of receipt.logs) {
        const bytes = log.topics.map((t) => t.slice(2)).join('') + log.data.slice(2);
        const c = mine.get(log.address.toLowerCase());
        if (!c) {
          mock += bytes;
          continue;
        }
        ours += bytes;
        const d = decodeEventLog({ abi: c.abi, data: log.data, topics: log.topics });
        const args = Object.fromEntries(Object.entries(d.args ?? {}).map(([k, v]) => [k, String(v)]));
        events.push({ step: steps[i] ?? String(i), contract: c.name, event: String(d.eventName), args });
      }
    }
    return { tx: hashes.length, ourBytes: ours.length / 2, ours: hits(ours), mock: hits(mock), events };
  }

  void it('the open escrow publishes the amounts; the sealed escrow publishes none of them', async function () {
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
    const parties = [freelancer.account.address, agency.account.address, deadline, 3n * DAY] as const;

    const openFlow = [
      await open.write.open([...parties, SHARE, FEE]),
      await open.write.deliver([1n, 'https://example.com/d'], { account: freelancer.account }),
      await open.write.release([1n]),
    ];
    const sealedFlow = [
      await sealed.write.open([...parties, s.externalEuint64, s.inputProof, f.externalEuint64, f.inputProof]),
      await sealed.write.deliver([1n, 'https://example.com/d'], { account: freelancer.account }),
      await sealed.write.release([1n]),
    ];
    const a = await seen(openFlow, [
      { name: 'OpenEscrow', address: open.address, abi: open.abi },
      { name: 'PlainUSDMock (ERC-20)', address: plain.address, abi: plain.abi },
    ]);
    const b = await seen(sealedFlow, [
      { name: 'SealedEscrow', address: sealed.address, abi: sealed.abi },
      { name: 'ConfidentialUSDMock (ERC-7984 mock)', address: conf.address, abi: conf.abi },
    ]);

    // Control: the scan must find the amounts where they are public, or a zero below proves nothing.
    assert.ok(a.ours.share > 0 && a.ours.fee > 0, `open escrow scan found no amount: ${JSON.stringify(a.ours)}`);
    assert.deepEqual(b.ours, { share: 0, fee: 0, total: 0 });

    // The parties still see their own line: the freelancer decrypts the share from the escrow handle.
    const [shareHandle] = await sealed.read.encryptedAmounts([1n]);
    const mine = await fhevm.helpers.decryptUint64({
      euint64: shareHandle,
      contractAddress: sealed.address,
      userAddress: freelancer.account.address,
    });
    assert.equal(mine, SHARE);

    const cell = (h: Hits) => `${String(h.share)} / ${String(h.fee)} / ${String(h.total)}`;
    const lines = [
      "| Escrow | Transactions | Bytes of our contracts' logs | Found in our logs (900 / 100 / 1,000) | Found in calldata + host logs, local cleartext host only |",
      '|---|---:|---:|---:|---:|',
      `| Open (plain ERC-20) | ${String(a.tx)} | ${String(a.ourBytes)} | ${cell(a.ours)} | ${cell(a.mock)} |`,
      `| Sealed (FHE) | ${String(b.tx)} | ${String(b.ourBytes)} | ${cell(b.ours)} | ${cell(b.mock)} |`,
    ];
    writeFileSync('docs/public-view.md', `${lines.join('\n')}\n`);
    const amounts = { share: String(SHARE), fee: String(FEE), total: String(SHARE + FEE), decimals: 6 };
    writeFileSync('docs/public-view.json', `${JSON.stringify({ amounts, open: a, sealed: b }, null, 2)}\n`);
    console.log(lines.join('\n'));
  });
});
