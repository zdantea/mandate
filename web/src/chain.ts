import { createPublicClient, defineChain, http, type Address } from "viem";

const CHAIN_ID = Number(import.meta.env.VITE_CHAIN_ID ?? "44005");
const RPC_URL = (import.meta.env.VITE_RPC_URL as string) ?? "https://rpc-test.qday.info";

export const aevumTestnet = defineChain({
  id: CHAIN_ID,
  name: CHAIN_ID === 44005 ? "QDay Aevum Testnet" : "Local chain",
  nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: { default: { name: "Aevum Explorer", url: "https://explorer-test.qday.info" } },
  testnet: true,
});

export const TUSD8: Address = (import.meta.env.VITE_TUSD8_ADDRESS as Address) ?? "0x456569838f1d43009A91ebA4263147Afd7233483";

// Filled from web/.env (see .env.example). Defaults are placeholders so the
// UI still renders before deployment; set real addresses for the demo.
export const VAULT: Address = (import.meta.env.VITE_VAULT_ADDRESS as Address) ?? "0x0000000000000000000000000000000000000000";
export const CHECKOUT: Address = (import.meta.env.VITE_CHECKOUT_ADDRESS as Address) ?? "0x0000000000000000000000000000000000000000";
export const DEPLOY_BLOCK = BigInt(import.meta.env.VITE_DEPLOY_BLOCK ?? "0");
export const DEMO_OWNER: Address | undefined = import.meta.env.VITE_DEMO_OWNER as Address | undefined;

export const publicClient = createPublicClient({ chain: aevumTestnet, transport: http() });

export const EXPLORER = "https://explorer-test.qday.info";
export const txUrl = (h: string) => `${EXPLORER}/tx/${h}`;
export const addrUrl = (a: string) => `${EXPLORER}/address/${a}`;

/** Aevum caps eth_getLogs at 1,000 blocks per call. */
export async function getEventsChunked(params: {
  address: Address;
  abi: any;
  eventName: string;
  fromBlock: bigint;
}): Promise<any[]> {
  const latest = await publicClient.getBlockNumber();
  const out: any[] = [];
  for (let from = params.fromBlock; from <= latest; from += 1000n) {
    const to = from + 999n > latest ? latest : from + 999n;
    const logs = await publicClient.getContractEvents({
      address: params.address,
      abi: params.abi,
      eventName: params.eventName as any,
      fromBlock: from,
      toBlock: to,
    });
    out.push(...logs);
  }
  return out;
}
