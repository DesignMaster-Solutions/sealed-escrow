# Sealed Escrow

**A small agency pays its freelancers in stablecoin, and today every rate, every bonus and every refund is public on the chain.** Competitors read what the agency pays, freelancers compare each other's rates, and clients see its margin. Sealed Escrow keeps the job escrow on BNB Smart Chain while the amounts stay encrypted with Zama FHE.

Entry for the **BNB Privacy Hackathon** (HackQuest, Dec 15, 2026 to Jan 15, 2027), track **Zama: Confidential Onchain Finance**.
Team: Design Master Solutions LLC (solo builder, Alan De Bortolo). Registered on HackQuest on Dec 15, 2026 ([proof](docs/hackquest-registered-2026-12-15.png)), submitted on Dec 22, 2026 ([project page](https://www.hackquest.io/projects/Sealed-Escrow), [X post](https://x.com/alandebortolo/status/2135330138665648444)).

Status (Dec 22, 2026): **live on BSC testnet at [`0xaa4c25f007a4616f17562d8d28465ee88484878c`](https://testnet.bscscan.com/address/0xaa4c25f007a4616f17562d8d28465ee88484878c). One job of 900 + 100 was opened, delivered and paid there from the published page, and none of the amounts is readable in its receipts.**

**Watch it:** [the pitch, 2 min 38 s](https://youtu.be/gwTT6A6zCRg) (script and scenes in [`video/demo.json`](video/demo.json)).

**Try it:** [seal a number in your browser](https://designmaster-solutions.github.io/sealed-escrow/app/), no wallet needed.

**See it:** [what an outsider sees, open escrow vs Sealed Escrow](https://designmaster-solutions.github.io/sealed-escrow/), the same job rendered from the events `test/PublicView.ts` recorded.

```bash
npm ci
npx hardhat test   # 9 tests: release, silent-client claim, refund, underfunded, overflow, per-payee decryption, roles, cost, public view
```

- [`contracts/SealedEscrow.sol`](contracts/SealedEscrow.sol): the escrow (`ZamaBscConfig`, chain 97 / 56).
- [`contracts/ConfidentialUSDMock.sol`](contracts/ConfidentialUSDMock.sol): local test stand-in exposing the ERC-7984 calls the escrow uses (`setOperator`, `confidentialTransfer`, `confidentialTransferFrom`). The npm release of OpenZeppelin Confidential Contracts (0.5.3) still pins `@fhevm/solidity` 0.11.1 while the current Zama template ships 0.14.9, so the escrow depends only on that interface; on BSC testnet `scripts/deploy.ts` wires it directly to Zama's official `cUSDCMock` proxy (`0xbD875FBC6048461f703691793049Da082CeF9e78`, `USDCMock` underlying `0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc`) after verifying all three ERC-7984 selectors in its EIP-1967 implementation (`0xc2200ccdb8900a7678f0223528536332c2496795`).

Two guards the tests prove: a client who owns less than share + fee opens a job worth **0 on both lines** (no partial payout, no revert that would leak the amount); and an encrypted share + fee that wraps past 2^64 is treated as a failed deposit (without the guard, the overflow test fails: the client loses the deposit).

## The web demo

**[Open it](https://designmaster-solutions.github.io/sealed-escrow/app/)** and seal a number: no wallet, no gas. The browser encrypts it with Zama's key for BNB Smart Chain testnet and Zama's relayer checks the proof. Measured on Dec 21, 2026 in Chrome on a desktop PC (one run each): 33.9 s the first time, which includes downloading the public key, and 11.5 s the second time. On a tablet (Redmi Pad 2, Dec 22, one run) it took 45.2 s.

Opening, delivering and paying a job runs on the same page with a wallet on BSC testnet; **Get 1,000 test cUSDC** mints and seals the test money. On Dec 22, 2026 a full job ran there on a Redmi Pad 2: from pressing the button to the page confirming the deposit, opening took 49 s, most of it sealing. The client read 900 and 100, the freelancer only 900, the agency only 100, and they ended with 900 and 100. A second job without balance opened empty and the page said so.

The same flow also runs against a local node:

```bash
npm run chain                                             # terminal 1
npx hardhat run scripts/deploy.ts --network localhost     # terminal 2
npm --prefix web ci && npm --prefix web run build
python3 -m http.server 8700 -d docs                       # then open http://127.0.0.1:8700/app/?local
```

With `?local` a menu switches between client, freelancer, agency and outsider. [`web/e2e.js`](web/e2e.js) clicks through the whole job in a real browser and checks that:

- the client reads 900 and 100, the freelancer reads only 900, the agency reads only 100, and the outsider gets no button to open anything;
- the public pane shows no amount;
- the freelancer ends with 900 more, and cannot collect before the review window ends;
- after a day of silence from the client, the freelancer collects the 900 without anyone's approval;
- after a missed deadline, the client gets the full 1,000 back, and the freelancer has nothing left to deliver;
- a client without enough balance is told the job opened empty. The contract cannot revert there, because a revert would reveal the shortfall, so the page decrypts the client's own line and says it.

Limits: the testnet job was signed by a scripted wallet injected into the page (the standard browser-wallet interface, three throwaway keys); MetaMask and Trust Wallet themselves have not been tried. Collecting after a silent client and the refund ran only on the local node, whose cleartext host proves the contract calls and the permissions, not the encryption. The two waiting periods are real contract checks, but the local run moves the local node's clock forward one day instead of waiting. Adding them (Dec 22, 2026) exposed a bug in the page, now fixed: it dated the deposit permission by the device's clock, so a client whose clock was over an hour behind the chain got "not operator".

## What privacy costs (measured, Dec 15, 2026)

Same job flow, same amounts (900 + 100), run side by side by [`test/Cost.ts`](test/Cost.ts) against a plaintext twin ([`contracts/baseline/OpenEscrow.sol`](contracts/baseline/OpenEscrow.sol), plain ERC-20). Gas from the receipts on the local FHEVM host; HCU (homomorphic complexity units) from `fhevm.computeTransactionHCU`, checked against the host's per-transaction caps, so the test fails if a step grows past what the chain accepts.

| Step                                  | Open escrow gas | Sealed escrow gas |    x | Sealed HCU (cap 20,000,000) | HCU depth (cap 5,000,000) |
| ------------------------------------- | --------------: | ----------------: | ---: | --------------------------: | ------------------------: |
| open (deposit share + fee)            |          184713 |           2558348 | 13.9 |                     2004192 |                   1463000 |
| deliver (link, no money)              |           54208 |             56405 |  1.0 |                           0 |                         0 |
| release (pay both lines)              |           88560 |           1124151 | 12.7 |                     1056128 |                    732000 |
| refund (deadline passed)              |           61135 |            665877 | 10.9 |                      690032 |                    528000 |
| happy path (open + deliver + release) |          327481 |           3738904 | 11.4 |                             |                           |

Reading it: keeping the amounts sealed costs about **11x the gas** of the open escrow on the paid path, almost all of it in `open` (decrypting nothing, it checks the deposit and the overflow with `select`) and in the two encrypted transfers. The heaviest step, `open`, uses **10% of the per-transaction HCU cap**, so a job can carry more payees before it hits the limit. `deliver` touches no ciphertext and costs the same in both.

Limits: gas varies by a few dozen units between runs (input proof bytes); these are local numbers (Hardhat + FHEVM mock host contracts), not BSC testnet receipts; the confidential token is the test mock, not cUSDT. The testnet gas is in the next section; HCU stays local because the FHEVM Hardhat plugin does not price transactions on chain 97.

## What an outsider sees (measured, Dec 15, 2026)

[`test/PublicView.ts`](test/PublicView.ts) runs the same job (open 900 + 100, deliver, release) through both escrows and scans every public byte of the three transactions for the amounts, written as on-chain words.

| Escrow              | Transactions | Bytes of our contracts' logs | Found in our logs (900 / 100 / 1,000) | Found in calldata + host logs, local cleartext host only |
| ------------------- | -----------: | ---------------------------: | ------------------------------------: | -------------------------------------------------------: |
| Open (plain ERC-20) |            3 |                          384 |                             1 / 1 / 1 |                                                1 / 1 / 0 |
| Sealed (FHE)        |            3 |                          416 |                             0 / 0 / 0 |                                                2 / 2 / 0 |

Reading it: the open escrow prints the share, the fee and the total in its own token transfer logs, which is exactly what a competitor reads on BscScan. The sealed escrow's contracts (escrow + token) emit 416 bytes of logs per job and none of them is an amount. The test fails if that changes, and its control (the open escrow must show the amounts) keeps a blind scanner from passing.

Limit, stated plainly: the right-hand column is not a leak in Sealed Escrow but a property of the local test host. On `@fhevm/host-contracts-cleartext` the input proof and the FHEVM executor log (`FHEVM_EXECUTOR_ADDRESS`) carry the plaintext so the mock can compute; on BSC testnet those bytes are ciphertext and a zero-knowledge proof. So the scan that counts is the one on real receipts, below.

## The same scan on BSC testnet (measured, Dec 22, 2026)

[`scripts/receipts.ts`](scripts/receipts.ts) reads the three transactions of the job paid on testnet, with Zama's official `cUSDCMock`, and searches every public byte for the amounts.

| Step                                                                                                         |     Gas |
| ------------------------------------------------------------------------------------------------------------ | ------: |
| [open](https://testnet.bscscan.com/tx/0x244a857b767e70ab4a203d0df231e759a28d4022569dc023e3db2da8988c22fe)    | 1447080 |
| [deliver](https://testnet.bscscan.com/tx/0xbfec6716b511f3e4aa23fed3966ea60b01012dad7a8859b7c1b92067d5f0e65f) |   78780 |
| [release](https://testnet.bscscan.com/tx/0x07c8884e3161882a43efe6ef151a9dff5b4c797ad0fc591262dd6ef496a91301) |  756957 |

| Public bytes scanned                    | Bytes | Found (900 / 100 / 1,000) |
| --------------------------------------- | ----: | ------------------------: |
| Job: logs of the escrow and the token   |   928 |                 0 / 0 / 0 |
| Job: calldata and Zama host logs        | 13676 |                 0 / 0 / 0 |
| Control: minting and wrapping the 1,000 |  2728 |                 0 / 0 / 6 |

Reading it: with real ciphertext the calldata and the Zama host logs show no amount either. The control proves the scan can see: turning ordinary test USDC into sealed cUSDC is a public transfer, so the 1,000 is there.

What that means in practice: **a client who wraps exactly the job total right before opening gives the total away.** Wrap a round sum ahead of time and pay several jobs from it. The split between freelancer and agency stays sealed either way. One job, one run.

## The flow

1. **Client opens a job**: deposits confidential USDT (cUSDT, ERC-7984) into the escrow. The amount and the split between payees (freelancer, agency fee) are encrypted inputs.
2. **Freelancer marks delivered**: posts the delivery link; the review clock starts. The link and the timestamps are public, the money is not.
3. **Client releases**, or the freelancer claims after a silent-client window, or the client is refunded after a missed deadline. Each payee receives an encrypted transfer.

## What stays encrypted, and who can decrypt

| Data                                           | Visible on chain      | Who can decrypt                             |
| ---------------------------------------------- | --------------------- | ------------------------------------------- |
| Job amount                                     | no (`euint64` handle) | client, payees of that job                  |
| Split per payee                                | no                    | client, and each payee only their own share |
| Payee balances                                 | no                    | the balance owner                           |
| Job state, deadlines, delivery link, addresses | yes                   | everyone (needed to enforce the rules)      |

The contract never branches on a decrypted value: release, claim and refund use FHE `select` so a failed or partial transfer does not leak the amount.

## Built during the window

- Solidity contract on the Zama Protocol (FHEVM library + OpenZeppelin Confidential Contracts), Foundry or Hardhat template from the Zama docs.
- Tests for the three exits (release, silent-client claim, refund) and for the access-control list on each handle.
- Deployment on BNB Smart Chain testnet against Zama's official `cUSDCMock` (`0xbD875FBC6048461f703691793049Da082CeF9e78`, listed on the HackQuest Zama track). Done on Dec 22, 2026 (0.00016 tBNB): `npx hardhat run scripts/deploy.ts` deploys locally and writes `docs/deployments/<chainId>.json`, which the web demo reads; with `--network bscTestnet` it reaches chain 97, checks that the Zama ACL, Coprocessor and KMSVerifier contracts are live there (all three live, 170 bytes each), verifies `cUSDCMock` (`6` decimals, implementation `0xc2200ccdb8900a7678f0223528536332c2496795`, 22,346 bytes) exposes `confidentialTransfer`, `confidentialTransferFrom` and `setOperator`, prices `SealedEscrow` against it before sending anything, and stops with exit 2 while the deployer (`0x528F91E65D1Cf0d505DfdeEa0aB0BDD582a2c498`) is short. Measured on chain 97 (Dec 16, 2026): ~1.80M gas at 0.1 gwei = 0.00022 tBNB with 20% headroom (down from ~2.68M gas when deploying a separate token mock).
- Web demo ([Zama SDK](https://docs.zama.org/protocol/sdk) 3.10, done, section above): open a job, deliver, release, claim or refund, next to a pane with what the whole chain can read.
- Measured: gas and HCU of each step versus a plaintext escrow on the local FHEVM host (done, table above); gas and public bytes on BSC testnet (done, table above).
- Article introducing the project (required: X thread or article): [Sealed Escrow on DEV](https://dev.to/alandebortolo/sealed-escrow-paying-freelancers-in-stablecoin-without-publishing-every-rate-zama-fhe-on-bnb-5he9), published Dec 16, 2026.
- Pitch video (required: up to three minutes): [youtu.be/gwTT6A6zCRg](https://youtu.be/gwTT6A6zCRg), 2 min 38 s. The side-by-side costs in it are local; the last column and the last scene are job 1 on BSC testnet.

## Prior art from the same builder

We shipped a plaintext USDC delivery escrow on another chain before this hackathon ([arc-delivery-escrow](https://github.com/DesignMaster-Solutions/arc-delivery-escrow)). It is only the reference for the business rules; no code is reused. The confidential contract, tests and app in this repository are written from scratch during the hackathon window.

## License

MIT
