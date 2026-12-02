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

// Live Aevum testnet deployment (see docs/deployment.md). Env vars in
// web/.env can override these; the defaults make the static build point at
// the real deployment so read-only mode works with no wallet and no setup.
export const VAULT: Address = (import.meta.env.VITE_VAULT_ADDRESS as Address) ?? "0xCb9Fcf2f3f9E0DAd0B15Ec095B5ec9b99D672F92";
export const CHECKOUT: Address = (import.meta.env.VITE_CHECKOUT_ADDRESS as Address) ?? "0x941F483Cd7C7B61245D29D6583a3B562Ef84b057";
export const DEPLOY_BLOCK = BigInt(import.meta.env.VITE_DEPLOY_BLOCK ?? "4651193");
export const DEMO_OWNER: Address | undefined = (import.meta.env.VITE_DEMO_OWNER as Address | undefined) ?? "0xe06c55aE19E68cB1dF32FCdd2A8fd97A691d1281";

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
