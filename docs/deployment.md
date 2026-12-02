# Deployment — Aevum Testnet (44005)

Deployed 2026-12-02. Explorer contract verification is not available on
Aevum yet, so this file pins the addresses to the exact source commit.

| Item | Value |
| --- | --- |
| MandateVault | [`0xCb9Fcf2f3f9E0DAd0B15Ec095B5ec9b99D672F92`](https://explorer-test.qday.info/address/0xCb9Fcf2f3f9E0DAd0B15Ec095B5ec9b99D672F92) |
| Checkout (demo merchant) | [`0x941F483Cd7C7B61245D29D6583a3B562Ef84b057`](https://explorer-test.qday.info/address/0x941F483Cd7C7B61245D29D6583a3B562Ef84b057) |
| tUSD8 | `0x456569838f1d43009A91ebA4263147Afd7233483` |
| Deployer / demo owner | `0xe06c55aE19E68cB1dF32FCdd2A8fd97A691d1281` |
| Merchant | `0x83AbF0A25926Da607173C9c9cA41E870F2f66b68` |
| Agent (ResearchBot) | `0x0529D4c793c43F1Dc6146e6bcF9C08cB22B7B410` |
| Deploy block | 4651212 |
| Source commit | `08654aa9da0a712bcb13811a31a34f764fffa82b` (contracts) |
| Deploy tx (vault) | [`0x7d65e89a…35340`](https://explorer-test.qday.info/tx/0x7d65e89ad1d17774e46a8fafa909e1525fbfb9ee27291db90fa9f68192735340) |
| Deploy tx (checkout) | [`0x778e1cd6…d8ffe`](https://explorer-test.qday.info/tx/0x778e1cd6fabdb1c90133c1e0c3c481efe861c4d0558a2af8bd8f93f3064d8ffe) |

RPC: `https://rpc-test.qday.info` · Explorer: https://explorer-test.qday.info

## Demo evidence transactions

Full storyline run on testnet 2026-12-02 (`agent/demo-report-testnet.json`,
regenerate with `pnpm demo:testnet`). Mandate id 1: per-payment cap 0.50,
daily cap 1.00, approval above 0.25 tUSD8.

| Step | Tx |
| --- | --- |
| Approve vault | [`0x82d4e06b…e29b`](https://explorer-test.qday.info/tx/0x82d4e06b387237aa37a1b9e70192f1c3fc76eb16385ed4e1d83196b3b726e29b) |
| Deposit 4.00 tUSD8 | [`0x600b5697…694d7`](https://explorer-test.qday.info/tx/0x600b5697bb528c5c04fc3067aceb51fd3a6f8ea5ca37de67dd48cee407d694d7) |
| Create mandate | [`0xec265d12…679fc`](https://explorer-test.qday.info/tx/0xec265d126308acba4e013c8731d5c00c56273812f5d750abfd60966aadc679fc) |
| Agent pays DataAPI 0.10 | [`0x1a1624ea…cc789`](https://explorer-test.qday.info/tx/0x1a1624ea85336809eb0ce1d1566877bad6c9140134adcc22f4109ecdbb2cc789) |
| Gasless intent → approval requested | [`0xaee9b421…ba504`](https://explorer-test.qday.info/tx/0xaee9b421683b077728bb80208172e5929e62a3a5d4bd194eb041fbee741ba504) |
| Owner approves → settled 0.40 | [`0xce790032…2944`](https://explorer-test.qday.info/tx/0xce790032d8fca90385c47f81303a43616ea4567208aa286fe563978b3c2f2944) |
| Agent pays Checkout order 0.20 | [`0xa0eeb811…48bd`](https://explorer-test.qday.info/tx/0xa0eeb8111d4cdd84b60d28db718e203aa319d1af66d9bf2f5672884574a748bd) |
| Agent pays DataAPI 0.20 (daily spent 0.90) | [`0xe0ebcb3d…2d83e`](https://explorer-test.qday.info/tx/0xe0ebcb3df7fef868c3ea321f149ffe329ad441e66a254c2ead3eabbd50a2d83e) |
| Revoke mandate | [`0xfd02a5fa…44bd`](https://explorer-test.qday.info/tx/0xfd02a5fa425c8d126aafc39948bcbb7855c2ff2aefe00266ef030a7416a144bd) |
| Withdraw 3.10 tUSD8 | [`0x957febbd…0509`](https://explorer-test.qday.info/tx/0x957febbd8ceae5be99b42b38600d35ea93fd3e83d576f77bde05b77433fa0509) |

Guardrail reverts verified against the live contract in the same run
(simulated calls, no tx): `PayeeNotAllowed`, `PerPaymentCapExceeded`,
`DailyCapExceeded`, `InvoiceAlreadyPaid`, `MandateInactive`.

End state: DataAPI 0.30, ComputeCloud 0.40, Merchant 0.20 tUSD8;
mandate 1 revoked with 0.90 spent of the 4.00 budget.
