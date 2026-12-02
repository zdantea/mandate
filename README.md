# Mandate

**Give your AI agent a budget with rules, not your keys.**

Mandate is scoped spending authority for AI agents, enforced on-chain on
QDay's Aevum testnet. An owner deposits tUSD8 into a vault and issues a
*mandate* to an agent's session key: a per-payment cap, a rolling daily
budget, a payee allowlist, and an approval threshold. The agent then pays
in real time — for data, compute, merchant orders — while the contract
enforces every rule. Payments above the threshold pause for the owner's
approval. The owner can revoke the mandate instantly, rotate the session
key, and withdraw the unspent budget at any time. Every action is an
on-chain event, so the audit trail is public and verifiable.

Built for **Aevum Builder Challenge #1** (QDay × DoraHacks), track:
*Native AI Assistants* / *Decentralized Payments*.

**Live demo:** https://muse.ai/s/mandate-demo-aevum-exd6sxe45xntx0xw/ZN51F90xUhWPB2dK76OBbWReYkb-WZnNJ2WtKg5p3eA
(read-only mode works without a wallet — it reads the demo mandate and
audit trail straight from Aevum testnet, chain 44005.)

## The problem

AI agents increasingly need to pay for things: API calls, data, GPU time,
merchant orders. Today that means one of two bad options:

1. **Hand the agent your keys** — one prompt injection or bug drains the wallet.
2. **Sign every payment yourself** — the agent stops being autonomous.

Mandate is the missing middle: the agent gets a *session key wrapped in
on-chain rules*. It can spend, but only inside a budget the owner set,
only to payees the owner allowlisted, and anything unusual waits for a
human tap.

## How it works

```
Owner ──deposit tUSD8──▶ MandateVault ──createMandate──▶ mandate #1
                                                              │
Agent (session key) ──pay / signed intent──▶ MandateVault checks:
                                                active? expired?
                                                per-payment cap?
                                                payee allowlisted?
                                                daily budget left?
                                                invoice unpaid?
                                                      │
                              amount ≤ threshold ─────┤──▶ settle → Paid event
                              amount > threshold ─────┘──▶ ApprovalRequested
                                                              │
Owner ──approveRequest──▶ re-check everything ──▶ settle → Paid event
Owner ──revokeMandate──▶ mandate dead, instantly
```

### The mandate

| Rule | Meaning |
| --- | --- |
| `perPaymentCap` | Largest single payment the agent may make |
| `dailyCap` | Rolling daily budget (resets at UTC midnight) |
| `approvalThreshold` | Payments above this pause for owner approval (`0` = approve everything) |
| payee allowlist | Who the agent may pay at all (or `allowAnyPayee`) |
| `expiresAt` | Mandate lifetime (`0` = no expiry) |
| invoice id | Each invoice can be paid once per mandate — no double-pay |

### Three ways to pay

- **`pay`** — the agent calls the vault directly (agent pays gas).
- **`payWithIntent`** — gasless: the agent signs an EIP-712 payment intent
  off-chain; anyone (a relayer, the merchant) submits it. The agent needs
  no tQDAY and never touches funds. Intents carry a per-mandate nonce, so
  they cannot be replayed, and rotating the session key kills outstanding
  intents.
- **`payCheckout`** — pays a merchant order on the Aevum starter kit's
  `Checkout` contract, inside the mandate (allowlist is checked against
  the Checkout address). The merchant's `Paid` event is the receipt.

### Safety model

- **Budget isolation.** Mandates draw only from the owner's vault balance,
  never from the owner's wallet. Worst case, a compromised agent spends
  the deposited budget — inside its caps — and nothing more.
- **Approval re-checks.** Approving a request re-validates caps,
  allowlist, expiry and balance at execution time. A request approved
  after revocation cannot execute.
- **Invoice reservation.** An invoice id is reserved the moment a payment
  is attempted or requested, so it can never settle twice. Rejecting a
  request releases the id for a retry under different terms.
- **Instant revocation + key rotation.** One transaction kills a mandate
  or swaps its session key.
- **Checks-effects-interactions + reentrancy guard** on every
  value-moving path; `SafeERC20` throughout; Shanghai-safe bytecode
  (checked with `tools/check-shanghai.mjs`).

## Repository layout

```
contracts/   Solidity (Foundry, Shanghai EVM)
  src/MandateVault.sol     the mandate engine
  src/Checkout.sol         merchant checkout (from the Aevum starter kit, MIT)
  src/MockUSD8.sol         local tUSD8 stand-in (starter kit, MIT)
  test/                    31 unit tests + 3 fork tests vs the real tUSD8
  script/Deploy.s.sol      deploys MandateVault + a demo Checkout
agent/       TypeScript + viem
  src/demo.ts              the full end-to-end storyline (local / fork / testnet)
web/         Vite + React dashboard (owner, agent, approvals, audit feed)
docs/        architecture notes + demo video script
tools/       Shanghai opcode checker (starter kit, MIT)
```

## Quickstart

Requirements: Node 22+, pnpm, Foundry.

```bash
# 1. Contracts: build, Shanghai check, unit tests
cd contracts && forge test
cd .. && node tools/check-shanghai.mjs contracts/out

# 2. Fork tests against the real tUSD8 (no funds needed)
cd contracts && forge test --match-path 'test/fork/*' --fork-url https://rpc-test.qday.info

# 3. Full demo storyline on a local chain (deploys everything itself)
anvil --hardfork shanghai &          # terminal 1
cd agent && pnpm install && pnpm demo:local

# 4. Web dashboard
cd web && pnpm install
cp .env.example .env                 # set the deployed addresses
pnpm dev
```

### Deploy to Aevum testnet

```bash
cast wallet import aevum-deployer --interactive   # a TEST wallet only
# fund it: QDay Discord /faucet <address>  →  1 tQDAY + 5 tUSD8
cd contracts
forge script script/Deploy.s.sol --rpc-url https://rpc-test.qday.info \
  --broadcast --legacy --account aevum-deployer
```

Then run the same storyline on testnet:

```bash
cd agent
VAULT_ADDRESS=0x… CHECKOUT_ADDRESS=0x… OWNER_KEY=0x… AGENT_KEY=0x… RELAYER_KEY=0x… \
  pnpm demo:testnet
```

## Demo storyline

`agent/src/demo.ts` runs the whole story with real transactions:

1. Owner deposits 4.00 tUSD8.
2. Owner issues **ResearchBot** a mandate: ≤0.50/payment, ≤1.00/day,
   approval above 0.25, 7 days, three allowlisted payees.
3. Agent buys data — 0.10 to DataAPI settles instantly.
4. Agent needs GPU time — 0.40 to ComputeCloud. The agent signs a gasless
   intent; a relayer submits; the payment pauses as an approval request.
   Owner approves; it settles.
5. Agent pays a merchant Checkout order — 0.20 settles, merchant paid.
6. Guardrails fire: paying a stranger (`PayeeNotAllowed`), 0.60
   (`PerPaymentCapExceeded`), blowing the daily budget
   (`DailyCapExceeded`), and replaying an invoice (`InvoiceAlreadyPaid`)
   all revert on-chain.
7. Owner revokes the mandate; the agent's next payment reverts
   (`MandateInactive`).
8. Owner withdraws the unspent 3.10. The audit summary is rebuilt purely
   from contract events.

## Aevum deployment

| Item | Value |
| --- | --- |
| Network | QDay Aevum Testnet (chain 44005) |
| RPC | https://rpc-test.qday.info |
| Explorer | https://explorer-test.qday.info |
| tUSD8 | `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals) |
| MandateVault | _set at deploy — see `docs/deployment.md`_ |
| Checkout (demo merchant) | _set at deploy — see `docs/deployment.md`_ |

> Explorer contract verification is not available on Aevum yet; the exact
> deployed commit is linked from `docs/deployment.md`.

## Credits & license

Built on the [Aevum starter kit](https://github.com/qday-io/aevum-starter-kit)
(MIT): `Checkout.sol`, `MockUSD8.sol`, the Shanghai checker, and the
network parameters come from the kit and are credited in-file. Everything
else — `MandateVault`, tests, agent demo, web UI — was written during the
challenge build window (16 Nov – 11 Dec 2026).

MIT — see [LICENSE](LICENSE).
