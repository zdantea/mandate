/**
 * Timed on-chain actions for the demo video recording (local anvil).
 * Usage: tsx src/video-actions.ts <setup|pay-gpu|approve|pay-checkout|revoke>
 * State is kept in video-state.json next to this file's package root.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, createWalletClient, defineChain, http, keccak256, stringToBytes, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { erc20Abi, vaultAbi } from "./abi.js";

const U = 1_000_000n;
const chain = defineChain({
  id: 31337, name: "Anvil", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["http://127.0.0.1:8545"] } },
});
const KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
] as Hex[];
const [owner, agent] = KEYS.map((k) => privateKeyToAccount(k));
const dataApi = privateKeyToAccount(KEYS[3]).address;
const computeCloud = privateKeyToAccount(KEYS[4]).address;
const merchant = privateKeyToAccount(KEYS[5]).address;
const pub = createPublicClient({ chain, transport: http() });
const w = (a: typeof owner) => createWalletClient({ account: a, chain, transport: http() });
const ow = w(owner), aw = w(agent);
const statePath = new URL("../video-state.json", import.meta.url);
const inv = (s: string) => keccak256(stringToBytes(s));
const send = async (p: Promise<Hex>) => { await pub.waitForTransactionReceipt({ hash: await p }); };

function artifact(name: string) {
  const json = JSON.parse(readFileSync(new URL(`../../contracts/out/${name}.sol/${name}.json`, import.meta.url), "utf8"));
  return { abi: json.abi, bytecode: json.bytecode.object as Hex };
}

async function setup() {
  const deploy = async (name: string, args: any[] = []) => {
    const a = artifact(name);
    const h = await ow.deployContract({ abi: a.abi, bytecode: a.bytecode, args });
    return (await pub.waitForTransactionReceipt({ hash: h })).contractAddress!;
  };
  const token = await deploy("MockUSD8");
  const vault = await deploy("MandateVault", [token]);
  const checkout = await deploy("Checkout", [token, merchant]);
  const block = await pub.getBlockNumber();
  await send(ow.writeContract({ address: token, abi: erc20Abi, functionName: "mint", args: [owner.address, 100n * U] }));
  await send(ow.writeContract({ address: token, abi: erc20Abi, functionName: "approve", args: [vault, 4n * U] }));
  await send(ow.writeContract({ address: vault, abi: vaultAbi, functionName: "deposit", args: [4n * U] }));
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 7 * 86400);
  await send(ow.writeContract({ address: vault, abi: vaultAbi, functionName: "createMandate", args: [agent.address, U / 2n, U, U / 4n, expiry, false] }));
  for (const p of [dataApi, computeCloud, checkout]) {
    await send(ow.writeContract({ address: vault, abi: vaultAbi, functionName: "setPayee", args: [1n, p, true] }));
  }
  await send(aw.writeContract({ address: vault, abi: vaultAbi, functionName: "pay", args: [1n, dataApi, U / 10n, inv("data-001")] }));
  writeFileSync(statePath, JSON.stringify({ token, vault, checkout, block: block.toString() }, null, 2));
  const env = [
    "VITE_CHAIN_ID=31337", "VITE_RPC_URL=http://127.0.0.1:8545",
    `VITE_TUSD8_ADDRESS=${token}`, `VITE_VAULT_ADDRESS=${vault}`,
    `VITE_CHECKOUT_ADDRESS=${checkout}`, `VITE_DEPLOY_BLOCK=${block}`,
    `VITE_DEMO_OWNER=${owner.address}`,
  ].join("\n");
  writeFileSync(new URL("../../web/.env", import.meta.url), env + "\n");
  console.log("setup done", vault);
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === "setup") return setup();
  const s = JSON.parse(readFileSync(statePath, "utf8"));
  const vault = s.vault as Address, checkout = s.checkout as Address;
  if (cmd === "pay-gpu") {
    await send(aw.writeContract({ address: vault, abi: vaultAbi, functionName: "pay", args: [1n, computeCloud, (U * 4n) / 10n, inv("gpu-001")] }));
    console.log("approval requested");
  } else if (cmd === "approve") {
    await send(ow.writeContract({ address: vault, abi: vaultAbi, functionName: "approveRequest", args: [1n] }));
    console.log("approved");
  } else if (cmd === "pay-checkout") {
    await send(aw.writeContract({ address: vault, abi: vaultAbi, functionName: "payCheckout", args: [1n, checkout, inv("order-001"), U / 5n] }));
    console.log("checkout paid");
  } else if (cmd === "revoke") {
    await send(ow.writeContract({ address: vault, abi: vaultAbi, functionName: "revokeMandate", args: [1n] }));
    console.log("revoked");
  } else {
    throw new Error(`unknown command ${cmd}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
