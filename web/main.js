import { ZamaSDK, cleartext, memoryStorage } from '@zama-fhe/sdk';
import { bscTestnet as zamaBsc, hardhat as zamaLocal } from '@zama-fhe/sdk/chains';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import {
  createPublicClient,
  createWalletClient,
  custom,
  formatUnits,
  http,
  isAddress,
  parseAbi,
  parseEventLogs,
  parseUnits,
  zeroHash,
} from 'viem';
import { bscTestnet, hardhat } from 'viem/chains';

// ?local runs the same page against `npm run chain`, where the node's own accounts play the three roles.
const LOCAL = new URLSearchParams(location.search).has('local');
const chain = LOCAL ? hardhat : bscTestnet;
const DECIMALS = 6;
const STATES = ['None', 'Open', 'Delivered', 'Released', 'Refunded'];
const MAX_U64 = 2n ** 64n - 1n;
// Zama binds a ciphertext to one contract and one user; with no wallet the try-out box uses this pair.
const TRY_CONTRACT = '0xbD875FBC6048461f703691793049Da082CeF9e78';
const TRY_USER = '0x528F91E65D1Cf0d505DfdeEa0aB0BDD582a2c498';

const escrowAbi = parseAbi([
  'function open(address freelancer, address agency, uint64 deadline, uint64 reviewWindow, bytes32 encShare, bytes shareProof, bytes32 encFee, bytes feeProof) returns (uint256)',
  'function deliver(uint256 id, string link)',
  'function release(uint256 id)',
  'function claim(uint256 id)',
  'function refund(uint256 id)',
  'function getJob(uint256 id) view returns (address client, address freelancer, address agency, uint64 deadline, uint64 reviewWindow, uint64 deliveredAt, uint8 state, string deliveryLink)',
  'function encryptedAmounts(uint256 id) view returns (bytes32 freelancerShare, bytes32 agencyFee)',
  'event JobOpened(uint256 indexed id, address indexed client, address indexed freelancer, address agency)',
]);
const tokenAbi = parseAbi([
  'function confidentialBalanceOf(address account) view returns (bytes32)',
  'function isOperator(address holder, address spender) view returns (bool)',
  'function setOperator(address operator, uint48 until)',
  'function underlying() view returns (address)',
]);
const mintMock = parseAbi(['function mint(address to, uint64 amount)']);
const mintErc20 = parseAbi(['function mint(address to, uint256 amount)']);

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const say = (text, bad = false) => {
  $('msg').textContent = text;
  $('msg').classList.toggle('bad', bad);
};
const money = (v) =>
  `${Number(formatUnits(v, DECIMALS)).toLocaleString('en-US', { maximumFractionDigits: DECIMALS })} cUSDC`;
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const date = (s) => new Date(Number(s) * 1000).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const same = (a, b) => a?.toLowerCase() === b?.toLowerCase();

function amount(text, name) {
  if (!/^\d+(\.\d{1,6})?$/.test(text.trim())) throw new Error(`${name}: use a number like 900 or 900.50`);
  const v = parseUnits(text.trim(), DECIMALS);
  if (v === 0n) throw new Error(`${name} must be more than zero`);
  if (v > MAX_U64) throw new Error(`${name} is too large`);
  return v;
}

const publicClient = createPublicClient({ chain, transport: http() });
const zama = LOCAL ? await localZama() : zamaBsc;
let wallet;
let account;
let sdk = makeSdk();
let addresses; // { token, SealedEscrow }
let shown; // job number on screen

// The SDK's hardhat preset (3.10.0) names other EIP-712 domains than the node of the current
// fhevm-hardhat-template (host contracts 0.14.1), so every permit is refused. Ask the node.
async function localZama() {
  const abi = parseAbi([
    'function eip712Domain() view returns (bytes1, string, string, uint256 chainId, address verifyingContract, bytes32, uint256[])',
  ]);
  const read = (address) => publicClient.readContract({ address, abi, functionName: 'eip712Domain' });
  const [kms, input] = await Promise.all([
    read(zamaLocal.kmsContractAddress),
    read(zamaLocal.inputVerifierContractAddress),
  ]);
  return {
    ...zamaLocal,
    gatewayChainId: Number(kms[3]),
    verifyingContractAddressDecryption: kms[4],
    verifyingContractAddressInputVerification: input[4],
  };
}

// Without an account the wallet client only satisfies createConfig: encrypting needs no signer.
function makeSdk(walletClient = createWalletClient({ chain, transport: http() })) {
  return new ZamaSDK(
    createConfig({
      chains: [zama],
      publicClient,
      walletClient,
      storage: memoryStorage,
      relayers: { [zama.id]: LOCAL ? cleartext() : web() },
    }),
  );
}

function setAccount(address, transport) {
  account = address;
  wallet = createWalletClient({ account: address, chain, transport });
  sdk.dispose?.();
  sdk = makeSdk(wallet);
  $('bal').textContent = 'hidden';
  $('connect').textContent = short(address);
  render();
}

async function connect() {
  if (LOCAL) return;
  if (!window.ethereum)
    throw new Error('No wallet found in this browser. Open this page in a browser with MetaMask or Trust Wallet.');
  const transport = custom(window.ethereum);
  const w = createWalletClient({ chain, transport });
  const [address] = await w.requestAddresses();
  try {
    await w.switchChain({ id: chain.id });
  } catch (e) {
    if (e.code !== 4902) throw e; // 4902: the wallet does not know the chain yet
    await w.addChain({ chain });
  }
  setAccount(address, transport);
}

async function send(request, doing) {
  say(`${doing} Confirm it in your wallet.`);
  const { request: checked } = await publicClient.simulateContract({ account, ...request });
  const hash = await wallet.writeContract(checked);
  say(`${doing} Waiting for the block.`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`Transaction ${hash} failed`);
  return receipt;
}

const escrow = (functionName, args) => ({ address: addresses.SealedEscrow, abi: escrowAbi, functionName, args });
const token = (functionName, args = []) => ({ address: addresses.token, abi: tokenAbi, functionName, args });

async function decrypt(encryptedValue, contractAddress) {
  if (encryptedValue === zeroHash) return 0n;
  return (await sdk.decryption.decryptValues([{ encryptedValue, contractAddress }]))[encryptedValue];
}

function need() {
  if (!addresses) throw new Error('The contract is not on BSC testnet yet. You can still seal a number above.');
  if (!account) throw new Error('Connect a wallet first.');
}

async function reveal() {
  need();
  say('Sign the message to read your own balance. It costs no gas.');
  const handle = await publicClient.readContract(token('confidentialBalanceOf', [account]));
  $('bal').textContent = money(await decrypt(handle, addresses.token));
  say('');
}

async function fund() {
  need();
  const value = 1000n * 10n ** BigInt(DECIMALS);
  if (LOCAL) {
    await send(
      { address: addresses.token, abi: mintMock, functionName: 'mint', args: [account, value] },
      'Minting test money.',
    );
  } else {
    const underlying = await publicClient.readContract(token('underlying'));
    await send(
      { address: underlying, abi: mintErc20, functionName: 'mint', args: [account, value] },
      '1 of 3: minting test USDC.',
    );
    say('2 and 3 of 3: approving and sealing it. Confirm both in your wallet.');
    await sdk.createWrappedToken(addresses.token).shield(value);
  }
  await reveal();
}

async function openJob(form) {
  need();
  const f = Object.fromEntries(new FormData(form));
  if (!isAddress(f.freelancer) || !isAddress(f.agency))
    throw new Error('Check the two addresses: one of them is not valid.');
  const share = amount(f.share, 'Freelancer share');
  const fee = amount(f.fee, 'Agency fee');
  if (share + fee > MAX_U64) throw new Error('Share plus fee is too large');

  say('Sealing both amounts in your browser.');
  // One proof covers both numbers, so the browser seals once (about 11 s on testnet) instead of twice.
  const { encryptedValues, inputProof } = await sdk.encrypt({
    values: [share, fee].map((value) => ({ value, type: 'euint64' })),
    contractAddress: addresses.SealedEscrow,
    userAddress: account,
  });
  // The token compares the permission with the block time, so a phone with a wrong clock must not set it.
  const { timestamp } = await publicClient.getBlock();
  // Asked after sealing, which can take half a minute: a permission about to end would expire meanwhile.
  if (!(await publicClient.readContract(token('isOperator', [account, addresses.SealedEscrow])))) {
    // One hour is enough: the escrow only pulls money inside open().
    await send(
      token('setOperator', [addresses.SealedEscrow, Number(timestamp) + 3600]),
      'Letting the escrow take this deposit.',
    );
  }
  const receipt = await send(
    escrow('open', [
      f.freelancer,
      f.agency,
      timestamp + BigInt(f.days) * 86400n,
      BigInt(f.review) * 86400n,
      encryptedValues[0],
      inputProof,
      encryptedValues[1],
      inputProof,
    ]),
    'Opening the job.',
  );
  const [log] = parseEventLogs({ abi: escrowAbi, eventName: 'JobOpened', logs: receipt.logs });
  shown = log.args.id;
  $('bal').textContent = 'hidden';
  await render();
  // A short balance does not revert (that would leak it): it opens a job worth zero, so the client must be told.
  const [shareHandle] = await publicClient.readContract(escrow('encryptedAmounts', [shown]));
  say('Job opened. Sign to confirm the deposit went through.');
  if ((await decrypt(shareHandle, addresses.SealedEscrow)) === 0n) {
    say(
      `Job ${shown} opened empty: your sealed balance is lower than ${money(share + fee)}. Nothing was taken. Add funds and open another job.`,
      true,
    );
  } else {
    say(
      `Job ${shown} is open and holds ${money(share + fee)}. Only you, the freelancer and the agency can read their lines.`,
    );
  }
}

function facts(title, rows) {
  const box = el('div');
  const dl = el('dl');
  for (const [k, v, cls] of rows) dl.append(el('dt', null, k), v instanceof Node ? v : el('dd', cls, v));
  box.append(el('h3', null, title), dl);
  return box;
}

async function render() {
  if (!shown || !addresses) return;
  const id = shown;
  const [[client, freelancer, agency, deadline, reviewWindow, deliveredAt, state, link], handles, block] =
    await Promise.all([
      publicClient.readContract(escrow('getJob', [id])),
      publicClient.readContract(escrow('encryptedAmounts', [id])),
      publicClient.getBlock(),
    ]);
  if (id !== shown) return; // another job was asked for meanwhile
  const box = $('job');
  box.replaceChildren();
  box.hidden = false;
  if (state === 0) return box.append(el('p', null, `Job ${id} does not exist.`));

  const lines = [
    ['Freelancer share', handles[0], same(account, client) || same(account, freelancer)],
    ['Agency fee', handles[1], same(account, client) || same(account, agency)],
  ];
  const mine = lines.map(([name, , can]) => [name, can ? 'sealed, yours to open' : 'sealed, not yours']);
  const pub = [
    ['State', STATES[state]],
    ...lines.map(([name, handle]) => [name, handle, 'hex']),
    ['Client, freelancer, agency', [client, freelancer, agency].map(short).join(', '), 'hex'],
    state === 1 ? ['Deliver by', date(deadline)] : ['Delivered', deliveredAt ? date(deliveredAt) : 'never'],
  ];
  if (link) {
    const dd = el('dd', 'hex');
    // The link is written by the freelancer: show it as text, clickable only when it is https.
    if (/^https:\/\//i.test(link)) {
      const a = el('a', null, link);
      a.href = link;
      a.rel = 'noopener noreferrer nofollow';
      a.target = '_blank';
      dd.append(a);
    } else dd.textContent = link;
    pub.push(['Delivery link', dd]);
  }
  const pair = el('div', 'pair');
  const own = facts(`Job ${id}, what you can read`, mine);
  pair.append(own, facts('What the whole chain can read', pub));
  box.append(pair);

  if (lines.some(([, , can]) => can)) {
    const b = el('button', 'link', 'Open my lines');
    b.type = 'button';
    b.onclick = () =>
      run(b, async () => {
        say('Sign the message to open your lines. It costs no gas.');
        for (const [i, [, handle, can]] of lines.entries()) {
          if (can) own.querySelectorAll('dd')[i].textContent = money(await decrypt(handle, addresses.SealedEscrow));
        }
        say('');
      });
    own.append(b);
  }

  const acts = el('div', 'acts');
  const act = (label, fn) => {
    const b = el('button', null, label);
    b.type = 'button';
    b.onclick = () => run(b, fn);
    acts.append(b);
  };
  const step = (name, args, doing, done) => async () => {
    await send(escrow(name, args()), doing);
    $('bal').textContent = 'hidden';
    await render();
    say(done);
  };
  const now = block.timestamp;
  if (state === 1 && same(account, freelancer) && now <= deadline) {
    const label = el('label', null, 'Delivery link ');
    label.append(el('small', null, 'public'));
    const input = el('input');
    input.type = 'url';
    input.placeholder = 'https://…';
    label.append(input);
    acts.append(label);
    act('Deliver', async () => {
      if (!/^https:\/\/\S+$/i.test(input.value)) throw new Error('Paste an https link to the delivery.');
      await step(
        'deliver',
        () => [id, input.value],
        'Posting the delivery.',
        'Delivered. The review clock is running.',
      )();
    });
  }
  if (state === 1 && same(account, client) && now > deadline)
    act(
      'Refund me',
      step('refund', () => [id], 'Refunding.', 'Refunded. The deposit is back in your sealed balance.'),
    );
  if (state === 2 && same(account, client))
    act(
      'Accept and pay',
      step('release', () => [id], 'Paying both lines.', 'Paid. Each side received its own sealed line.'),
    );
  if (state === 2 && same(account, freelancer)) {
    if (now >= deliveredAt + reviewWindow)
      act(
        'Collect my share',
        step('claim', () => [id], 'Collecting.', 'Paid. The client stayed silent past the review window.'),
      );
    else
      box.append(
        el('p', null, `If the client stays silent, you can collect from ${date(deliveredAt + reviewWindow)}.`),
      );
  }
  if (acts.children.length) box.append(acts);
}

async function trySeal(form) {
  const value = amount(new FormData(form).get('amount'), 'Amount');
  say(
    LOCAL
      ? 'Sealing against the local test host.'
      : 'Sealing. The first time downloads the public key, which can take a minute.',
  );
  const t = performance.now();
  const { encryptedValues, inputProof } = await sdk.encrypt({
    values: [{ value, type: 'euint64' }],
    contractAddress: TRY_CONTRACT,
    userAddress: account ?? TRY_USER,
  });
  const seconds = ((performance.now() - t) / 1000).toFixed(1);
  $('tryOut').replaceChildren(
    facts('What you typed', [
      ['Amount', money(value)],
      ['Time to seal and check', `${seconds} s`],
    ]),
    facts('What the chain would get', [
      ['Handle', encryptedValues[0], 'hex'],
      ['Proof', `${((inputProof.length - 2) / 2).toLocaleString('en-US')} bytes, ${inputProof.slice(0, 26)}…`, 'hex'],
    ]),
  );
  $('tryOut').hidden = false;
  say('');
}

async function run(button, fn) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    await fn();
  } catch (e) {
    console.error(e, e.cause);
    say(
      e.code === 4001 || /user rejected/i.test(e.message)
        ? 'You cancelled it in the wallet. Nothing was sent.'
        : (e.shortMessage ?? e.message),
      true,
    );
  } finally {
    button.disabled = false;
  }
}

const onSubmit = (id, fn) =>
  $(id).addEventListener('submit', (ev) => {
    ev.preventDefault();
    run(ev.submitter ?? ev.target.querySelector('[type=submit]'), () => fn(ev.target));
  });
onSubmit('tryForm', trySeal);
onSubmit('openForm', openJob);
onSubmit('jobForm', async (form) => {
  if (!addresses) need();
  shown = BigInt(new FormData(form).get('id'));
  await render();
});
$('connect').onclick = () => run($('connect'), connect);
$('reveal').onclick = () => run($('reveal'), reveal);
$('fund').onclick = () => run($('fund'), fund);
window.ethereum?.on?.('accountsChanged', ([a]) =>
  a ? account && setAccount(a, custom(window.ethereum)) : location.reload(),
);
window.ethereum?.on?.('chainChanged', () => location.reload());

// Written by scripts/deploy.ts; a 404 means the contract is not on this chain yet.
const res = await fetch(`../deployments/${chain.id}.json`, { cache: 'no-cache' }).catch(() => null);
if (res?.ok) addresses = await res.json();
$('net').textContent = addresses
  ? `Live on ${chain.name}: contract ${addresses.SealedEscrow}`
  : 'The contract is not on BSC testnet yet, so jobs are off. Sealing a number below already runs against the real testnet.';
for (const id of ['openForm', 'jobForm', 'reveal', 'fund', 'connect']) {
  const n = $(id);
  for (const c of n.matches('form') ? n.elements : [n]) c.disabled = !addresses;
}
if (LOCAL && addresses) {
  const list = (await publicClient.request({ method: 'eth_accounts' })).slice(0, 4);
  for (const [i, name] of ['client', 'freelancer', 'agency', 'outsider'].entries())
    $('role').append(new Option(name, list[i]));
  $('role').onchange = () => setAccount($('role').value, http());
  $('roleBox').hidden = false;
  $('connect').hidden = true;
  $('openForm').elements.freelancer.value = list[1];
  $('openForm').elements.agency.value = list[2];
  setAccount(list[0], http());
}
