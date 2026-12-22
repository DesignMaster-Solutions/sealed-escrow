Picture a small agency that pays its freelancers in stablecoins. Through a normal escrow contract, every rate, every bonus and every refund is public. A competitor can read what the agency pays. A freelancer can compare their rate with the next one. A client can subtract and see the margin.

So for the BNB Privacy Hackathon (Zama track) I am building **Sealed Escrow**: the job escrow stays on BNB Smart Chain, the rules stay public and enforceable, and the amounts stay encrypted with Zama's fully homomorphic encryption (FHEVM).

Code (MIT): https://github.com/DesignMaster-Solutions/sealed-escrow
What an outsider sees, open escrow vs sealed escrow: https://designmaster-solutions.github.io/sealed-escrow/

The pitch in two and a half minutes:

{% embed https://youtu.be/8euHFE6vbAs %}

## The flow

1. The client opens a job and deposits confidential USD (ERC-7984). The total and the split between payees (freelancer share, agency fee) are encrypted inputs.
2. The freelancer marks the job delivered and posts the delivery link. The link and the timestamps are public. The money is not.
3. The client releases, or the freelancer claims after a silent-client window, or the client is refunded after a missed deadline. Each payee receives an encrypted transfer.

## What stays encrypted, and who can decrypt it

| Data                                           | Visible on chain      | Who can decrypt                             |
| ---------------------------------------------- | --------------------- | ------------------------------------------- |
| Job amount                                     | no (`euint64` handle) | client, payees of that job                  |
| Split per payee                                | no                    | client, and each payee only their own share |
| Payee balances                                 | no                    | the balance owner                           |
| Job state, deadlines, delivery link, addresses | yes                   | everyone (needed to enforce the rules)      |

The contract never branches on a decrypted value. Release, claim and refund use `FHE.select`, so a failed or partial transfer does not leak the amount through a revert.

## Two guards the tests prove

- A client who owns less than share + fee opens a job worth **0 on both lines**. No partial payout, and no revert that would tell an observer the deposit was too small.
- An encrypted share + fee that wraps past 2^64 is treated as a failed deposit. Without that guard the overflow test fails: the client loses the deposit.

## What privacy costs, measured

I ran the same job (900 + 100) through Sealed Escrow and through a plaintext twin with a plain ERC-20, side by side, on the local FHEVM host. Gas comes from the receipts, HCU from `fhevm.computeTransactionHCU`.

| Step                       | Open escrow gas | Sealed escrow gas |    x |
| -------------------------- | --------------: | ----------------: | ---: |
| open (deposit share + fee) |         184,713 |         2,558,348 | 13.9 |
| deliver (link, no money)   |          54,208 |            56,405 |  1.0 |
| release (pay both lines)   |          88,560 |         1,124,151 | 12.7 |
| happy path total           |         327,481 |         3,738,904 | 11.4 |

About 11x the gas on the paid path. The heaviest step, `open`, uses 10% of the per-transaction HCU cap, so a job has room for more payees.

I also scanned every public byte of the three transactions for the amounts. The open escrow prints share, fee and total in its own token transfer logs, which is exactly what anyone reads on an explorer. Sealed Escrow and its token emit 416 bytes of logs per job and none of them is an amount. The test fails if that changes, and its control (the open escrow must show the amounts) keeps a blind scanner from passing.

## Where it stands, honestly

- Contract and tests: done, running on the FHEVM mock (`npx hardhat test`).
- BSC testnet: the deploy script targets Zama's official `cUSDCMock` on chain 97 (`0xbD875FBC6048461f703691793049Da082CeF9e78`), checks that the Zama ACL, Coprocessor and KMSVerifier are live there and that the token exposes the three ERC-7984 calls the escrow uses, then prices the deploy: about 1.8M gas, 0.00022 tBNB. It stops before sending because the deployer wallet is still unfunded. The numbers above are local (Hardhat + FHEVM mock host), not testnet receipts, and the scan above is only conclusive once it runs on testnet receipts, where the input proof is real ciphertext.
- Next: the testnet deploy, the same measurements on real receipts, and the web demo against the testnet.

## One question for FHEVM builders

When a job opens, I read the amount actually moved back from `confidentialTransferFrom`, set `funded = moved == total` (and no overflow), zero both lines with `FHE.select` when it is false, and send `leftover = moved - (share + fee)` straight back to the client, all without decrypting. Against an ERC-7984 token that silently moves 0 on insufficient balance, is reading the moved amount back the pattern you use, or do you guard the deposit another way? I would like to hear how others handle it.
