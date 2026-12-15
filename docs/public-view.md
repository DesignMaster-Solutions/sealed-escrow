| Escrow              | Transactions | Bytes of our contracts' logs | Found in our logs (900 / 100 / 1,000) | Found in calldata + host logs, local cleartext host only |
| ------------------- | -----------: | ---------------------------: | ------------------------------------: | -------------------------------------------------------: |
| Open (plain ERC-20) |            3 |                          384 |                             1 / 1 / 1 |                                                1 / 1 / 0 |
| Sealed (FHE)        |            3 |                          416 |                             0 / 0 / 0 |                                                2 / 2 / 0 |
