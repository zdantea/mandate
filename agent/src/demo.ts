/**
 * Mandate end-to-end demo.
 *
 * One storyline, three targets:
 *   local   — plain anvil (31337); deploys MockUSD8 + MandateVault + Checkout itself.
 *   fork    — local fork of Aevum (440050); VAULT_ADDRESS / CHECKOUT_ADDRESS env, owner pre-funded.
 *   testnet — Aevum testnet (44005); VAULT_ADDRESS / CHECKOUT_ADDRESS env, OWNER_KEY funded via faucet.
 *
 * The story: an owner gives an AI agent ("ResearchBot") a mandate —
 * 0.50 tUSD8 per payment, 1.00 per day, human approval above 0.25,
 * three allowlisted payees. The agent then pays for data and compute,
 * hits every guardrail, and finally gets revoked. Every step is a real
 * transaction; rejections are real contract reverts.
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  keccak256,
  stringToBytes,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { checkoutAbi, erc20Abi, INTENT_TYPES, vaultAbi } from "./abi.js";

const U = 1_000_000n;
const fmt = (a: bigint) => `${(Number(a) / 1e6).toFixed(2)} tUSD8`;
const inv = (s: string) => keccak256(stringToBytes(s));

const target = (process.argv[2] ?? "local") as "local" | "fork" | "testnet";

const chains = {
  local: defineChain({
    id: 31337,
    name: "Anvil (local)",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: ["http://127.0.0.1:8545"] } },
  }),
  fork: defineChain({
    id: 440050,
    name: "Aevum fork (local)",
    nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 },
    rpcUrls: { default: { http: ["http://127.0.0.1:8555"] } },
  }),
  testnet: defineChain({
    id: 44005,
    name: "QDay Aevum Testnet",
    nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 },
    rpcUrls: { default: { http: ["https://rpc-test.qday.info"] } },
    blockExplorers: { default: { name: "Aevum Explorer", url: "https://explorer-test.qday.info" } },
  }),
};
const chain = chains[target];
const explorer = chain.blockExplorers?.default.url;
const txLink = (h: string) => (explorer ? `${explorer}/tx/${h}` : h);

// Anvil's public test keys — local mode only.
const ANVIL_KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
  "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e",
] as Hex[];

function keyFromEnv(name: string, fallbackIdx: number): Hex {
  const v = process.env[name];
  if (v) return v as Hex;
  if (target === "local") return ANVIL_KEYS[fallbackIdx];
  throw new Error(`Set ${name} in the environment for ${target} mode`);
}

const owner = privateKeyToAccount(keyFromEnv("OWNER_KEY", 0));
const agent = privateKeyToAccount(keyFromEnv("AGENT_KEY", 1));
const relayer = privateKeyToAccount(keyFromEnv("RELAYER_KEY", 2));
const dataApi = privateKeyToAccount(keyFromEnv("DATAAPI_KEY", 3)).address;
const computeCloud = privateKeyToAccount(keyFromEnv("COMPUTE_KEY", 4)).address;
const merchant = privateKeyToAccount(keyFromEnv("MERCHANT_KEY", 5)).address;
const stranger = privateKeyToAccount(keyFromEnv("STRANGER_KEY", 6)).address;

const publicClient = createPublicClient({ chain, transport: http() });
const wallet = (account: typeof owner) => createWalletClient({ account, chain, transport: http() });
const ownerWallet = wallet(owner);
const agentWallet = wallet(agent);
const relayerWallet = wallet(relayer);

const TUSD8: Address = "0x456569838f1d43009A91ebA4263147Afd7233483";

const report: { step: string; result: string; tx?: string }[] = [];
function log(step: string, result: string, tx?: string) {
  report.push({ step, result, tx });
  console.log(`  ${result}${tx ? `\n    tx: ${txLink(tx)}` : ""}`);
}
function step(title: string) {
  console.log(`\n=== ${title} ===`);
}

async function send(
  label: string,
  fn: () => Promise<Hex>,
): Promise<Hex> {
  const hash = await fn();
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${label} reverted on-chain (${hash})`);
  log(label, `✓ ${label}`, hash);
  return hash;
}

/** Run a call that must revert; report the contract's error name. */
async function expectRevert(label: string, fn: () => Promise<unknown>, expected: string) {
  try {
    await fn();
    log(label, `✗ ${label} — expected revert ${expected} but it succeeded`);
    throw new Error(`${label}: expected revert ${expected}`);
  } catch (e: any) {
    const name = e?.data?.errorName ?? e?.cause?.data?.errorName ?? e?.name ?? "revert";
    const ok = name === expected;
    log(label, `${ok ? "✓" : "✗"} ${label} — blocked by contract: ${name}`);
    if (!ok) throw new Error(`${label}: expected ${expected}, got ${name}`);
  }
}

function artifact(name: string): { abi: any; bytecode: Hex } {
  const path = new URL(`../../contracts/out/${name}.sol/${name}.json`, import.meta.url);
  const json = JSON.parse(readFileSync(path, "utf8"));
  return { abi: json.abi, bytecode: json.bytecode.object };
}

async function deployLocal() {
  const mock = artifact("MockUSD8");
  const vaultA = artifact("MandateVault");
  const checkoutA = artifact("Checkout");
  const tokenHash = await ownerWallet.deployContract({ abi: mock.abi, bytecode: mock.bytecode });
  const token = (await publicClient.waitForTransactionReceipt({ hash: tokenHash })).contractAddress!;
  const vaultHash = await ownerWallet.deployContract({
    abi: vaultA.abi,
    bytecode: vaultA.bytecode,
    args: [token],
  });
  const vault = (await publicClient.waitForTransactionReceipt({ hash: vaultHash })).contractAddress!;
  const checkoutHash = await ownerWallet.deployContract({
    abi: checkoutA.abi,
    bytecode: checkoutA.bytecode,
    args: [token, merchant],
  });
  const checkout = (await publicClient.waitForTransactionReceipt({ hash: checkoutHash })).contractAddress!;
  await send("Mint 100 tUSD8 (mock) to owner", () =>
    ownerWallet.writeContract({ address: token, abi: erc20Abi, functionName: "mint", args: [owner.address, 100n * U] }),
  );
  return { token, vault, checkout };
}

async function main() {
  console.log(`Mandate demo — target: ${target} (chain ${chain.id})`);
  console.log(`Owner ${owner.address}\nAgent ${agent.address} (ResearchBot)`);

  let token: Address = TUSD8;
  let vault: Address;
  let checkout: Address;
  if (target === "local") {
    step("Deploy MockUSD8 + MandateVault + Checkout (local)");
    ({ token, vault, checkout } = await deployLocal());
  } else {
    vault = process.env.VAULT_ADDRESS as Address;
    checkout = process.env.CHECKOUT_ADDRESS as Address;
    if (!vault || !checkout) throw new Error("Set VAULT_ADDRESS and CHECKOUT_ADDRESS");
  }
  console.log(`Token ${token}\nVault ${vault}\nCheckout ${checkout} (merchant ${merchant})`);

  const read = (functionName: string, args: any[] = [], address: Address = vault, abi: any = vaultAbi) =>
    publicClient.readContract({ address, abi, functionName, args } as any);

  step("1. Owner deposits 4.00 tUSD8 into the vault");
  await send("Approve vault", () =>
    ownerWallet.writeContract({ address: token, abi: erc20Abi, functionName: "approve", args: [vault, 4n * U] }),
  );
  await send("Deposit 4.00 tUSD8", () =>
    ownerWallet.writeContract({ address: vault, abi: vaultAbi, functionName: "deposit", args: [4n * U] }),
  );

  step("2. Owner issues ResearchBot a mandate");
  console.log("  per-payment cap 0.50 · daily cap 1.00 · approval above 0.25 · 7 days");
  console.log(`  allowlist: DataAPI ${dataApi}, ComputeCloud ${computeCloud}, Checkout ${checkout}`);
  const mandateId = (await read("nextMandateId")) as bigint;
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 7 * 24 * 3600);
  await send("Create mandate", () =>
    ownerWallet.writeContract({
      address: vault,
      abi: vaultAbi,
      functionName: "createMandate",
      args: [agent.address, U / 2n, U, U / 4n, expiry, false],
    }),
  );
  for (const [name, payee] of [["DataAPI", dataApi], ["ComputeCloud", computeCloud], ["Checkout", checkout]] as const) {
    await send(`Allowlist ${name}`, () =>
      ownerWallet.writeContract({ address: vault, abi: vaultAbi, functionName: "setPayee", args: [mandateId, payee, true] }),
    );
  }

  step("3. Agent buys data: 0.10 tUSD8 to DataAPI (invoice data-001)");
  await send("Agent pays DataAPI 0.10", () =>
    agentWallet.writeContract({
      address: vault,
      abi: vaultAbi,
      functionName: "pay",
      args: [mandateId, dataApi, U / 10n, inv("data-001")],
    }),
  );

  step("4. Agent needs GPU time: 0.40 tUSD8 to ComputeCloud — above the approval threshold");
  const m = (await read("getMandate", [mandateId])) as any;
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const signature = await agentWallet.signTypedData({
    account: agent,
    domain: { name: "MandateVault", version: "1", chainId: chain.id, verifyingContract: vault },
    types: INTENT_TYPES,
    primaryType: "PaymentIntent",
    message: {
      mandateId,
      payee: computeCloud,
      checkout: "0x0000000000000000000000000000000000000000" as Address,
      amount: (U * 4n) / 10n,
      invoiceId: inv("gpu-001"),
      nonce: m.intentNonce as bigint,
      deadline,
    },
  });
  console.log("  Agent signed an EIP-712 intent (no gas, no funds touched). Relayer submits:");
  const requestId = (await read("nextRequestId")) as bigint;
  await send("Relayer submits intent → approval requested", () =>
    relayerWallet.writeContract({
      address: vault,
      abi: vaultAbi,
      functionName: "payWithIntent",
      args: [mandateId, computeCloud, "0x0000000000000000000000000000000000000000", (U * 4n) / 10n, inv("gpu-001"), deadline, signature],
    }),
  );
  console.log(`  ComputeCloud balance before approval: ${fmt((await read("balanceOf", [computeCloud], token, erc20Abi)) as bigint)}`);
  await send("Owner approves request → payment settles", () =>
    ownerWallet.writeContract({ address: vault, abi: vaultAbi, functionName: "approveRequest", args: [requestId] }),
  );

  step("5. Agent pays a merchant Checkout order: 0.20 tUSD8 (order-001)");
  await send("Agent pays Checkout order", () =>
    agentWallet.writeContract({
      address: vault,
      abi: vaultAbi,
      functionName: "payCheckout",
      args: [mandateId, checkout, inv("order-001"), U / 5n],
    }),
  );
  console.log(`  Checkout.isPaid(order-001) = ${await read("isPaid", [inv("order-001")], checkout, checkoutAbi)}`);

  step("6. Guardrails: every bad payment is blocked on-chain");
  await expectRevert("Pay a stranger (not allowlisted)", () =>
    publicClient.simulateContract({
      address: vault, abi: vaultAbi, functionName: "pay",
      args: [mandateId, stranger, U / 10n, inv("evil-001")], account: agent,
    }), "PayeeNotAllowed");
  await expectRevert("Pay 0.60 (over per-payment cap)", () =>
    publicClient.simulateContract({
      address: vault, abi: vaultAbi, functionName: "pay",
      args: [mandateId, dataApi, (U * 6n) / 10n, inv("big-001")], account: agent,
    }), "PerPaymentCapExceeded");
  await send("Agent pays DataAPI 0.20 (invoice data-002) — daily spent now 0.90", () =>
    agentWallet.writeContract({
      address: vault, abi: vaultAbi, functionName: "pay",
      args: [mandateId, dataApi, U / 5n, inv("data-002")],
    }),
  );
  await expectRevert("Pay 0.20 more (over daily cap)", () =>
    publicClient.simulateContract({
      address: vault, abi: vaultAbi, functionName: "pay",
      args: [mandateId, dataApi, U / 5n, inv("data-003")], account: agent,
    }), "DailyCapExceeded");
  await expectRevert("Replay invoice data-001 (double-pay)", () =>
    publicClient.simulateContract({
      address: vault, abi: vaultAbi, functionName: "pay",
      args: [mandateId, dataApi, U / 10n, inv("data-001")], account: agent,
    }), "InvoiceAlreadyPaid");

  step("7. Owner revokes the mandate");
  await send("Revoke mandate", () =>
    ownerWallet.writeContract({ address: vault, abi: vaultAbi, functionName: "revokeMandate", args: [mandateId] }),
  );
  await expectRevert("Agent pays after revocation", () =>
    publicClient.simulateContract({
      address: vault, abi: vaultAbi, functionName: "pay",
      args: [mandateId, dataApi, U / 20n, inv("after-revoke")], account: agent,
    }), "MandateInactive");

  step("8. Owner withdraws the unspent budget");
  const left = (await read("balances", [owner.address])) as bigint;
  console.log(`  Vault balance left: ${fmt(left)} (spent 0.90 of 4.00)`);
  await send(`Withdraw ${fmt(left)}`, () =>
    ownerWallet.writeContract({ address: vault, abi: vaultAbi, functionName: "withdraw", args: [left] }),
  );

  step("Audit summary (from contract events)");
  // Aevum caps eth_getLogs at 1,000 blocks per call, so scan in chunks
  // starting at FROM_BLOCK (set it to the deploy block on testnet).
  const fromBlock = BigInt(process.env.FROM_BLOCK ?? "0");
  const latest = await publicClient.getBlockNumber();
  const paid: any[] = [];
  for (let from = fromBlock; from <= latest; from += 1000n) {
    const to = from + 999n > latest ? latest : from + 999n;
    paid.push(
      ...(await publicClient.getContractEvents({
        address: vault, abi: vaultAbi, eventName: "Paid", fromBlock: from, toBlock: to,
      })),
    );
  }
  for (const e of paid) {
    const a: any = e.args;
    console.log(`  Paid ${fmt(a.amount)} → ${a.payee} (invoice ${a.invoiceId.slice(0, 10)}…) tx ${txLink(e.transactionHash)}`);
  }
  console.log(`\nBalances — DataAPI ${fmt((await read("balanceOf", [dataApi], token, erc20Abi)) as bigint)}, ComputeCloud ${fmt((await read("balanceOf", [computeCloud], token, erc20Abi)) as bigint)}, Merchant ${fmt((await read("balanceOf", [merchant], token, erc20Abi)) as bigint)}`);

  writeFileSync(
    new URL(`../demo-report-${target}.json`, import.meta.url),
    JSON.stringify({ target, chainId: chain.id, token, vault, checkout, mandateId: mandateId.toString(), report }, null, 2),
  );
  console.log(`\nReport written to demo-report-${target}.json`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
