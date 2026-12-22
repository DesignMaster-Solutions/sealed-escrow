import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { zeroHash } from 'viem';

const SHARE = 900_000_000n; // 900 cUSD (6 decimals) to the freelancer
const FEE = 100_000_000n; // 100 cUSD agency fee
const DAY = 86_400n;

void describe('SealedEscrow', async function () {
  const { fhevm, viem } = await network.create();
  const [client, freelancer, agency, outsider] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();
  const testClient = await viem.getTestClient();

  async function now(): Promise<bigint> {
    return (await publicClient.getBlock()).timestamp;
  }

  type Hex = `0x${string}`;
  type Token = { address: Hex; read: { confidentialBalanceOf(args: [Hex]): Promise<Hex> } };
  async function balance(token: Token, who: { account: { address: Hex } }) {
    const handle = await token.read.confidentialBalanceOf([who.account.address]);
    if (handle === zeroHash) return 0n; // never-touched balance
    return fhevm.helpers.decryptUint64({
      euint64: handle,
      contractAddress: token.address,
      userAddress: who.account.address,
    });
  }

  async function setup(mint = SHARE + FEE, share = SHARE, fee = FEE) {
    const token = await viem.deployContract('ConfidentialUSDMock');
    const escrow = await viem.deployContract('SealedEscrow', [token.address]);
    await token.write.mint([client.account.address, mint]);
    await token.write.setOperator([escrow.address, Number((await now()) + 30n * DAY)]);
    const encShare = await fhevm.helpers.encryptUint64({
      value: share,
      contractAddress: escrow.address,
      userAddress: client.account.address,
    });
    const encFee = await fhevm.helpers.encryptUint64({
      value: fee,
      contractAddress: escrow.address,
      userAddress: client.account.address,
    });
    await escrow.write.open([
      freelancer.account.address,
      agency.account.address,
      (await now()) + 7n * DAY,
      3n * DAY,
      encShare.externalEuint64,
      encShare.inputProof,
      encFee.externalEuint64,
      encFee.inputProof,
    ]);
    return { token, escrow };
  }

  void it('release pays the freelancer share and the agency fee, nothing to the client', async function () {
    const { token, escrow } = await setup();
    assert.equal(await balance(token, client), 0n);
    await escrow.write.deliver([1n, 'https://example.com/delivery.zip'], { account: freelancer.account });
    await escrow.write.release([1n]);
    assert.equal(await balance(token, freelancer), SHARE);
    assert.equal(await balance(token, agency), FEE);
    assert.equal(await balance(token, client), 0n);
    assert.equal((await escrow.read.getJob([1n]))[6], 3); // Released
  });

  void it('freelancer claims only after the silent-client review window', async function () {
    const { token, escrow } = await setup();
    await escrow.write.deliver([1n, 'https://example.com/d'], { account: freelancer.account });
    await assert.rejects(escrow.write.claim([1n], { account: freelancer.account }), /review window open/);
    await testClient.increaseTime({ seconds: Number(3n * DAY) });
    await testClient.mine({ blocks: 1 });
    await escrow.write.claim([1n], { account: freelancer.account });
    assert.equal(await balance(token, freelancer), SHARE);
    assert.equal(await balance(token, agency), FEE);
  });

  void it('client is refunded the full deposit when nothing was delivered by the deadline', async function () {
    const { token, escrow } = await setup();
    await assert.rejects(escrow.write.refund([1n]), /deadline not reached/);
    await testClient.increaseTime({ seconds: Number(8n * DAY) });
    await testClient.mine({ blocks: 1 });
    await assert.rejects(escrow.write.deliver([1n, 'late'], { account: freelancer.account }), /past deadline/);
    await escrow.write.refund([1n]);
    assert.equal(await balance(token, client), SHARE + FEE);
    assert.equal(await balance(token, freelancer), 0n);
  });

  void it('underfunded job holds zero on both lines and pays out nothing', async function () {
    const { token, escrow } = await setup(SHARE); // client owns less than share + fee
    await escrow.write.deliver([1n, 'x'], { account: freelancer.account });
    await escrow.write.release([1n]);
    assert.equal(await balance(token, freelancer), 0n);
    assert.equal(await balance(token, agency), 0n);
    assert.equal(await balance(token, client), SHARE); // untouched
  });

  void it('overflowing share + fee is rejected as a failed deposit, not a payout bigger than the deposit', async function () {
    const max = 2n ** 64n - 1n;
    const { token, escrow } = await setup(SHARE + FEE, max, 2n);
    await escrow.write.deliver([1n, 'x'], { account: freelancer.account });
    await escrow.write.release([1n]);
    assert.equal(await balance(token, freelancer), 0n);
    assert.equal(await balance(token, client), SHARE + FEE);
  });

  void it('each payee decrypts only its own line; an outsider decrypts nothing', async function () {
    const { escrow } = await setup();
    const [shareHandle, feeHandle] = await escrow.read.encryptedAmounts([1n]);
    const dec = (h: `0x${string}`, who: typeof client) =>
      fhevm.helpers.decryptUint64({ euint64: h, contractAddress: escrow.address, userAddress: who.account.address });
    assert.equal(await dec(shareHandle, freelancer), SHARE);
    assert.equal(await dec(feeHandle, agency), FEE);
    assert.equal(await dec(shareHandle, client), SHARE);
    await assert.rejects(dec(feeHandle, freelancer));
    await assert.rejects(dec(shareHandle, agency));
    await assert.rejects(dec(shareHandle, outsider));
  });

  void it('only the right party moves each step', async function () {
    const { escrow } = await setup();
    await assert.rejects(escrow.write.deliver([1n, 'x'], { account: outsider.account }), /not freelancer/);
    await escrow.write.deliver([1n, 'x'], { account: freelancer.account });
    await assert.rejects(escrow.write.release([1n], { account: freelancer.account }), /not client/);
    await assert.rejects(escrow.write.refund([1n]), /not open/);
  });
});
