# Sealed Escrow

**A small agency pays its freelancers in stablecoin, and today every rate, every bonus and every refund is public on the chain.** Competitors read what we pay, freelancers compare each other's rates, and clients see our margin. Sealed Escrow keeps the job escrow on BNB Smart Chain while the amounts stay encrypted with Zama FHE.

Entry for the **BNB Privacy Hackathon** (HackQuest, Dec 15, 2026 to Jan 15, 2027), track **Zama: Confidential Onchain Finance**.
Team: Design Master Solutions LLC (solo builder, Alan De Bortolo). Registered on HackQuest on Dec 15, 2026 ([proof](docs/hackquest-registered-2026-12-15.png)).

Status: **scope only.** No contract or app code yet; everything below is the plan built during the hackathon window.

## The flow

1. **Client opens a job**: deposits confidential USDT (cUSDT, ERC-7984) into the escrow. The amount and the split between payees (freelancer, agency fee) are encrypted inputs.
2. **Freelancer marks delivered**: posts the delivery link; the review clock starts. The link and the timestamps are public, the money is not.
3. **Client releases**, or the freelancer claims after a silent-client window, or the client is refunded after a missed deadline. Each payee receives an encrypted transfer.

## What stays encrypted, and who can decrypt

| Data | Visible on chain | Who can decrypt |
|---|---|---|
| Job amount | no (`euint64` handle) | client, payees of that job |
| Split per payee | no | client, and each payee only their own share |
| Payee balances | no | the balance owner |
| Job state, deadlines, delivery link, addresses | yes | everyone (needed to enforce the rules) |

The contract never branches on a decrypted value: release, claim and refund use FHE `select` so a failed or partial transfer does not leak the amount.

## Built during the window

- Solidity contract on the Zama Protocol (FHEVM library + OpenZeppelin Confidential Contracts), Foundry or Hardhat template from the Zama docs.
- Tests for the three exits (release, silent-client claim, refund) and for the access-control list on each handle.
- Deployment on BNB Smart Chain testnet with the cUSDCMock/cUSDT test token.
- Web demo (Zama SDK): create a job, deliver, release, and a "public view" pane that shows what an outsider sees on the explorer.
- Measured: gas and wall-clock time of each step on BSC testnet versus a plaintext escrow, reported in this README.
- 3-minute video and an X thread introducing the project.

## Prior art from the same builder

We shipped a plaintext USDC delivery escrow on another chain before this hackathon ([arc-delivery-escrow](https://github.com/DesignMaster-Solutions/arc-delivery-escrow)). It is only the reference for the business rules; no code is reused. The confidential contract, tests and app in this repository are written from scratch during the hackathon window.

## License

MIT
