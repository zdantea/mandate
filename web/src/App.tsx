import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createWalletClient,
  custom,
  formatUnits,
  keccak256,
  parseUnits,
  stringToBytes,
  type Address,
  type Hash,
} from "viem";
import { checkoutAbi, erc20Abi, vaultAbi } from "./abi";
import { addrUrl, CHECKOUT, DEMO_OWNER, DEPLOY_BLOCK, getEventsChunked, publicClient, TUSD8, txUrl, VAULT, aevumTestnet } from "./chain";

type Mandate = {
  id: bigint;
  owner: Address;
  agent: Address;
  perPaymentCap: bigint;
  dailyCap: bigint;
  approvalThreshold: bigint;
  expiresAt: bigint;
  allowAnyPayee: boolean;
  active: boolean;
  spentToday: bigint;
  intentNonce: bigint;
};

type ApprovalReq = {
  id: bigint;
  mandateId: bigint;
  payee: Address;
  checkout: Address;
  invoiceId: string;
  amount: bigint;
  requestedAt: bigint;
  status: number;
};

type FeedItem = {
  kind: string;
  text: string;
  tx: string;
  block: bigint;
};

const fmt = (a: bigint) => `${formatUnits(a, 6)} tUSD8`;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;

export default function App() {
  const [account, setAccount] = useState<Address | undefined>();
  const [watchOwner, setWatchOwner] = useState<Address | undefined>(DEMO_OWNER);
  const [mandates, setMandates] = useState<Mandate[]>([]);
  const [requests, setRequests] = useState<ApprovalReq[]>([]);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [vaultBalance, setVaultBalance] = useState<bigint>(0n);
  const [walletBalance, setWalletBalance] = useState<bigint>(0n);
  const [status, setStatus] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [lastTx, setLastTx] = useState<Hash | undefined>();

  // forms
  const [depositAmt, setDepositAmt] = useState("1.00");
  const [agentAddr, setAgentAddr] = useState("");
  const [perCap, setPerCap] = useState("0.50");
  const [dailyCap, setDailyCap] = useState("1.00");
  const [threshold, setThreshold] = useState("0.25");
  const [expiryDays, setExpiryDays] = useState("7");
  const [allowAny, setAllowAny] = useState(false);
  const [payeeAddr, setPayeeAddr] = useState("");
  const [payMandate, setPayMandate] = useState("");
  const [payTo, setPayTo] = useState("");
  const [payAmt, setPayAmt] = useState("0.10");
  const [payInvoice, setPayInvoice] = useState("invoice-001");

  const owner = account ?? watchOwner;
  const isOwnerView = !!account;

  const walletClient = useMemo(() => {
    if (typeof window === "undefined" || !(window as any).ethereum) return undefined;
    return createWalletClient({ chain: aevumTestnet, transport: custom((window as any).ethereum) });
  }, [account]);

  const refresh = useCallback(async () => {
    if (VAULT === ZERO) return;
    try {
      const nextId = (await publicClient.readContract({
        address: VAULT, abi: vaultAbi, functionName: "nextMandateId",
      })) as bigint;
      const list: Mandate[] = [];
      for (let id = 1n; id < nextId; id++) {
        const m: any = await publicClient.readContract({
          address: VAULT, abi: vaultAbi, functionName: "getMandate", args: [id],
        });
        const spent = (await publicClient.readContract({
          address: VAULT, abi: vaultAbi, functionName: "spentTodayOf", args: [id],
        })) as bigint;
        list.push({ id, ...m, spentToday: spent });
      }
      setMandates(list);

      const nextReq = (await publicClient.readContract({
        address: VAULT, abi: vaultAbi, functionName: "nextRequestId",
      })) as bigint;
      const reqs: ApprovalReq[] = [];
      for (let id = 1n; id < nextReq; id++) {
        const r: any = await publicClient.readContract({
          address: VAULT, abi: vaultAbi, functionName: "getRequest", args: [id],
        });
        reqs.push({ id, ...r });
      }
      setRequests(reqs);

      if (owner) {
        setVaultBalance((await publicClient.readContract({
          address: VAULT, abi: vaultAbi, functionName: "balances", args: [owner],
        })) as bigint);
        setWalletBalance((await publicClient.readContract({
          address: TUSD8, abi: erc20Abi, functionName: "balanceOf", args: [owner],
        })) as bigint);
      }

      const names = ["Deposited", "Withdrawn", "MandateCreated", "PayeeUpdated", "Paid", "ApprovalRequested", "Approved", "Rejected", "MandateRevoked"] as const;
      const items: FeedItem[] = [];
      for (const name of names) {
        const logs = await getEventsChunked({ address: VAULT, abi: vaultAbi, eventName: name, fromBlock: DEPLOY_BLOCK });
        for (const l of logs) {
          const a: any = l.args;
          let text: string = name;
          if (name === "Paid") text = `Paid ${fmt(a.amount)} → ${short(a.payee)} (mandate #${a.mandateId})`;
          if (name === "Deposited") text = `Deposited ${fmt(a.amount)}`;
          if (name === "Withdrawn") text = `Withdrew ${fmt(a.amount)}`;
          if (name === "MandateCreated") text = `Mandate #${a.mandateId} created for agent ${short(a.agent)}`;
          if (name === "PayeeUpdated") text = `Payee ${short(a.payee)} ${a.allowed ? "allowlisted" : "removed"} (mandate #${a.mandateId})`;
          if (name === "ApprovalRequested") text = `Approval requested: ${fmt(a.amount)} → ${short(a.payee)}`;
          if (name === "Approved") text = `Request #${a.requestId} approved`;
          if (name === "Rejected") text = `Request #${a.requestId} rejected`;
          if (name === "MandateRevoked") text = `Mandate #${a.mandateId} revoked`;
          items.push({ kind: name, text, tx: l.transactionHash, block: l.blockNumber });
        }
      }
      items.sort((x, y) => (y.block > x.block ? 1 : -1));
      setFeed(items.slice(0, 40));
    } catch (e: any) {
      setStatus(`Could not read chain state: ${e?.shortMessage ?? e?.message ?? e}`);
    }
  }, [owner]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 15000);
    return () => clearInterval(t);
  }, [refresh]);

  async function connect() {
    if (!walletClient) {
      setStatus("No injected wallet found. Install MetaMask (or any EIP-1193 wallet) to act as owner/agent.");
      return;
    }
    try {
      const [addr] = await walletClient.requestAddresses();
      setAccount(addr);
      setWatchOwner(addr);
      setStatus(`Connected ${short(addr)}`);
    } catch (e: any) {
      setStatus(`Connect failed: ${e?.shortMessage ?? e?.message ?? e}`);
    }
  }

  async function act(label: string, fn: () => Promise<Hash>) {
    setBusy(true);
    setStatus(`${label}…`);
    try {
      const hash = await fn();
      setLastTx(hash);
      await publicClient.waitForTransactionReceipt({ hash });
      setStatus(`${label} confirmed.`);
      await refresh();
    } catch (e: any) {
      const name = e?.data?.errorName ?? e?.cause?.data?.errorName;
      setStatus(name ? `${label} blocked by contract: ${name}` : `${label} failed: ${e?.shortMessage ?? e?.message ?? e}`);
    } finally {
      setBusy(false);
    }
  }

  const write = (functionName: string, args: any[], address: Address = VAULT, abi: any = vaultAbi) =>
    walletClient!.writeContract({ account: account!, address, abi, functionName, args, type: "legacy" } as any);

  const myMandates = mandates.filter((m) => !owner || m.owner.toLowerCase() === owner.toLowerCase());
  const pending = requests.filter((r) => r.status === 0);

  return (
    <div className="page">
      <header className="hero">
        <div className="brand">
          <div className="mark">M</div>
          <div>
            <h1>Mandate</h1>
            <p>Scoped spending authority for AI agents — a budget with rules, not your keys.</p>
          </div>
        </div>
        <div className="hero-actions">
          {account ? (
            <span className="pill ok">{short(account)}</span>
          ) : (
            <button className="primary" onClick={connect}>Connect wallet</button>
          )}
          <a className="pill link" href={addrUrl(VAULT)} target="_blank" rel="noreferrer">Vault on explorer</a>
        </div>
      </header>

      <section className="explainer">
        <div>
          <strong>How it works</strong>
          <p>
            The owner deposits tUSD8 and issues a mandate to an agent's session key: a per-payment cap, a daily
            budget, a payee allowlist, and an approval threshold. The agent pays in real time — payments above the
            threshold pause for the owner's approval, and the owner can revoke the mandate instantly. Every action
            is an on-chain event, so the audit trail is public and verifiable.
          </p>
        </div>
        <div className="stats">
          <div><span>Vault balance</span><strong>{fmt(vaultBalance)}</strong></div>
          <div><span>Wallet tUSD8</span><strong>{fmt(walletBalance)}</strong></div>
          <div><span>Mandates</span><strong>{myMandates.length}</strong></div>
          <div><span>Pending approvals</span><strong>{pending.length}</strong></div>
        </div>
      </section>

      {status && (
        <div className="status">
          {status}
          {lastTx && <> · <a href={txUrl(lastTx)} target="_blank" rel="noreferrer">view tx</a></>}
        </div>
      )}

      <main className="grid">
        <section className="card">
          <h2>Owner · fund the vault</h2>
          <p className="hint">Mandates draw only from this balance. The agent can never reach the rest of your wallet.</p>
          <label>Amount (tUSD8)</label>
          <input value={depositAmt} onChange={(e) => setDepositAmt(e.target.value)} inputMode="decimal" />
          <div className="row">
            <button disabled={!isOwnerView || busy} onClick={() => act("Approve + deposit", async () => {
              const amt = parseUnits(depositAmt || "0", 6);
              const h = await write("approve", [VAULT, amt], TUSD8, erc20Abi);
              await publicClient.waitForTransactionReceipt({ hash: h });
              return write("deposit", [amt]);
            })}>Deposit</button>
            <button disabled={!isOwnerView || busy} onClick={() => act("Withdraw", () =>
              write("withdraw", [parseUnits(depositAmt || "0", 6)]))}>Withdraw</button>
          </div>

          <h3>Issue a mandate</h3>
          <label>Agent session-key address</label>
          <input value={agentAddr} onChange={(e) => setAgentAddr(e.target.value)} placeholder="0x…" />
          <div className="row2">
            <div><label>Per-payment cap</label><input value={perCap} onChange={(e) => setPerCap(e.target.value)} /></div>
            <div><label>Daily cap</label><input value={dailyCap} onChange={(e) => setDailyCap(e.target.value)} /></div>
          </div>
          <div className="row2">
            <div><label>Approval above</label><input value={threshold} onChange={(e) => setThreshold(e.target.value)} /></div>
            <div><label>Expires in (days, 0 = never)</label><input value={expiryDays} onChange={(e) => setExpiryDays(e.target.value)} /></div>
          </div>
          <label className="check">
            <input type="checkbox" checked={allowAny} onChange={(e) => setAllowAny(e.target.checked)} />
            Allow any payee (skip allowlist)
          </label>
          <button className="primary" disabled={!isOwnerView || busy || !agentAddr} onClick={() => act("Create mandate", () => {
            const days = Number(expiryDays || "0");
            const expiry = days > 0 ? BigInt(Math.floor(Date.now() / 1000) + days * 86400) : 0n;
            return write("createMandate", [
              agentAddr as Address,
              parseUnits(perCap || "0", 6),
              parseUnits(dailyCap || "0", 6),
              parseUnits(threshold || "0", 6),
              expiry,
              allowAny,
            ]);
          })}>Create mandate</button>

          <h3>Manage allowlist</h3>
          <label>Mandate id</label>
          <input value={payMandate} onChange={(e) => setPayMandate(e.target.value)} placeholder="1" />
          <label>Payee address</label>
          <input value={payeeAddr} onChange={(e) => setPayeeAddr(e.target.value)} placeholder="0x…" />
          <div className="row">
            <button disabled={!isOwnerView || busy || !payMandate || !payeeAddr} onClick={() => act("Allowlist payee", () =>
              write("setPayee", [BigInt(payMandate), payeeAddr as Address, true]))}>Allow</button>
            <button disabled={!isOwnerView || busy || !payMandate || !payeeAddr} onClick={() => act("Remove payee", () =>
              write("setPayee", [BigInt(payMandate), payeeAddr as Address, false]))}>Remove</button>
          </div>
        </section>

        <section className="card">
          <h2>Mandates</h2>
          {myMandates.length === 0 && <p className="hint">No mandates yet for this owner.</p>}
          {myMandates.map((m) => {
            const pct = m.dailyCap > 0n ? Math.min(100, Number((m.spentToday * 100n) / m.dailyCap)) : 0;
            return (
              <div key={m.id.toString()} className="mandate">
                <div className="mandate-head">
                  <strong>Mandate #{m.id.toString()}</strong>
                  <span className={m.active ? "pill ok" : "pill bad"}>{m.active ? "active" : "revoked"}</span>
                </div>
                <p>Agent <a href={addrUrl(m.agent)} target="_blank" rel="noreferrer">{short(m.agent)}</a></p>
                <p>Per payment ≤ {fmt(m.perPaymentCap)} · approval above {fmt(m.approvalThreshold)}</p>
                <p>{m.allowAnyPayee ? "Any payee allowed" : "Allowlisted payees only"} · {m.expiresAt === 0n ? "no expiry" : `expires ${new Date(Number(m.expiresAt) * 1000).toLocaleDateString()}`}</p>
                <div className="bar"><div style={{ width: `${pct}%` }} /></div>
                <p className="hint">Spent today {fmt(m.spentToday)} of {fmt(m.dailyCap)}</p>
                {isOwnerView && m.active && (
                  <button disabled={busy} onClick={() => act("Revoke mandate", () => write("revokeMandate", [m.id]))}>Revoke now</button>
                )}
              </div>
            );
          })}

          <h3>Approval queue</h3>
          {pending.length === 0 && <p className="hint">Nothing waiting. Payments above a mandate's threshold land here.</p>}
          {pending.map((r) => (
            <div key={r.id.toString()} className="request">
              <p><strong>{fmt(r.amount)}</strong> → {short(r.payee)} · mandate #{r.mandateId.toString()}</p>
              <p className="hint">Invoice {r.invoiceId.slice(0, 10)}… · requested {new Date(Number(r.requestedAt) * 1000).toLocaleString()}</p>
              {isOwnerView && (
                <div className="row">
                  <button className="primary" disabled={busy} onClick={() => act("Approve request", () => write("approveRequest", [r.id]))}>Approve & pay</button>
                  <button disabled={busy} onClick={() => act("Reject request", () => write("rejectRequest", [r.id]))}>Reject</button>
                </div>
              )}
            </div>
          ))}
        </section>

        <section className="card">
          <h2>Agent · make a payment</h2>
          <p className="hint">
            Connect the agent's session-key wallet and pay. The contract enforces the mandate — try breaking a rule
            and watch it revert. For gasless payments, the agent signs an EIP-712 intent instead (see the agent CLI).
          </p>
          <label>Mandate id</label>
          <input value={payMandate} onChange={(e) => setPayMandate(e.target.value)} placeholder="1" />
          <label>Payee address</label>
          <input value={payTo} onChange={(e) => setPayTo(e.target.value)} placeholder="0x…" />
          <div className="row2">
            <div><label>Amount (tUSD8)</label><input value={payAmt} onChange={(e) => setPayAmt(e.target.value)} /></div>
            <div><label>Invoice id</label><input value={payInvoice} onChange={(e) => setPayInvoice(e.target.value)} /></div>
          </div>
          <div className="row">
            <button className="primary" disabled={!account || busy || !payMandate || !payTo} onClick={() => act("Agent payment", () =>
              write("pay", [BigInt(payMandate), payTo as Address, parseUnits(payAmt || "0", 6), keccak256(stringToBytes(payInvoice))]))}>
              Pay
            </button>
            <button disabled={!account || busy || !payMandate} onClick={() => act("Pay Checkout order", () =>
              write("payCheckout", [BigInt(payMandate), CHECKOUT, keccak256(stringToBytes(payInvoice)), parseUnits(payAmt || "0", 6)]))}>
              Pay merchant Checkout
            </button>
          </div>

          <h3>Audit trail (on-chain events)</h3>
          <div className="feed">
            {feed.length === 0 && <p className="hint">No activity yet.</p>}
            {feed.map((f, i) => (
              <div key={i} className="feed-item">
                <span className="feed-kind">{f.kind}</span>
                <span>{f.text}</span>
                <a href={txUrl(f.tx)} target="_blank" rel="noreferrer">tx</a>
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer>
        <p>
          MandateVault <a href={addrUrl(VAULT)} target="_blank" rel="noreferrer">{short(VAULT)}</a> · Checkout{" "}
          <a href={addrUrl(CHECKOUT)} target="_blank" rel="noreferrer">{short(CHECKOUT)}</a> · tUSD8{" "}
          <a href={addrUrl(TUSD8)} target="_blank" rel="noreferrer">{short(TUSD8)}</a> · QDay Aevum Testnet (44005).
          Test tokens only — no real funds.
        </p>
      </footer>
    </div>
  );
}
