# Demo video script (2–3 minutes)

The recorded video (`docs/assets/mandate-demo.mp4`) follows this script.
It was captured against a local chain with the real contracts; the same
storyline runs on Aevum testnet via `pnpm demo:testnet`, and the testnet
transaction hashes are listed in `docs/deployment.md`.

| Time | On screen | Caption / narration |
| --- | --- | --- |
| 0:00 | Dashboard loads | "Mandate — give your AI agent a budget with rules, not your keys." |
| 0:08 | Mandate card | "The owner deposited 4 tUSD8 and issued ResearchBot a mandate: max 0.50 per payment, 1.00 per day." |
| 0:16 | Audit feed | "The agent already bought data for 0.10 tUSD8 — settled instantly, inside its mandate." |
| 0:24 | Approval queue (empty) | "Now the agent needs GPU time: 0.40 tUSD8 — above the 0.25 approval threshold." |
| 0:30 | Queue fills | "The payment paused. It sits in the owner's approval queue — no funds moved." |
| 0:38 | Queue clears | "The owner approves — the contract re-checks every rule, then settles." |
| 0:46 | Audit feed grows | "Settled. The audit trail is built purely from on-chain events." |
| 0:54 | Feed: Checkout Paid | "The agent pays a merchant Checkout order — 0.20 tUSD8, inside the same mandate." |
| 1:02 | Mandate card → revoked | "Done with the agent? The owner revokes the mandate — instantly." |
| 1:10 | End card | "Caps, allowlists, approvals, revocation — enforced by the contract, not by trust." |

## Live presentation notes (Demo Day, if top 5)

- Open the dashboard (read-only view of the testnet deployment).
- Show the mandate card and the daily-spend bar.
- Trigger a fresh approval request from the agent CLI, approve it live.
- Show one guardrail revert (pay a non-allowlisted address).
- Revoke, then show the agent's next payment reverting.
- Close on the audit feed + explorer links.
