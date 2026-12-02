"""Records the Mandate demo video: live UI + real on-chain actions."""
import subprocess
import sys

from playwright.sync_api import sync_playwright

AGENT_DIR = "/home/hatch/workspace/goals/aevum-builder-challenge/hidden_files/mandate/agent"
TSX = f"{AGENT_DIR}/node_modules/.bin/tsx"


def act(cmd: str) -> None:
    subprocess.run([TSX, "src/video-actions.ts", cmd], cwd=AGENT_DIR, check=True, capture_output=True, text=True)


def caption(page, text: str) -> None:
    page.evaluate(
        """(t) => {
          let el = document.getElementById('demo-caption');
          if (!el) {
            el = document.createElement('div');
            el.id = 'demo-caption';
            el.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:28px;z-index:9999;background:rgba(8,18,38,0.92);color:#eef2ff;border:1px solid #6ee7b7;border-radius:14px;padding:14px 22px;font:600 24px Inter,system-ui,sans-serif;max-width:86%;text-align:center;box-shadow:0 10px 40px rgba(0,0,0,.5)';
            document.body.appendChild(el);
          }
          el.textContent = t;
        }""",
        text,
    )


def main() -> None:
    # Chain state was prepared by `tsx src/video-actions.ts setup` and the
    # web build already carries those addresses.
    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(
            viewport={"width": 1440, "height": 900},
            record_video_dir="/tmp/mandate-video",
            record_video_size={"width": 1440, "height": 900},
        )
        page = ctx.new_page()
        page.goto("http://127.0.0.1:4173/", wait_until="networkidle")
        page.wait_for_timeout(3500)
        caption(page, "Mandate — give your AI agent a budget with rules, not your keys")
        page.wait_for_timeout(4500)
        caption(page, "The owner deposited 4 tUSD8 and issued ResearchBot a mandate: max 0.50 per payment, 1.00 per day")
        page.wait_for_timeout(5000)
        caption(page, "The agent already bought data for 0.10 tUSD8 — settled instantly, inside its mandate")
        page.wait_for_timeout(4500)

        caption(page, "Now the agent needs GPU time: 0.40 tUSD8 — above the 0.25 approval threshold")
        page.wait_for_timeout(2500)
        act("pay-gpu")
        page.reload(wait_until="networkidle")
        page.wait_for_timeout(2500)
        caption(page, "The payment paused. It sits in the owner's approval queue — no funds moved")
        page.wait_for_timeout(5000)

        caption(page, "The owner approves — the contract re-checks every rule, then settles")
        page.wait_for_timeout(2000)
        act("approve")
        page.reload(wait_until="networkidle")
        page.wait_for_timeout(2500)
        caption(page, "Settled. The audit trail below is built purely from on-chain events")
        page.wait_for_timeout(4500)

        caption(page, "The agent pays a merchant Checkout order — 0.20 tUSD8, inside the same mandate")
        page.wait_for_timeout(2000)
        act("pay-checkout")
        page.reload(wait_until="networkidle")
        page.wait_for_timeout(4500)

        caption(page, "Done with the agent? The owner revokes the mandate — instantly")
        page.wait_for_timeout(2000)
        act("revoke")
        page.reload(wait_until="networkidle")
        page.wait_for_timeout(2500)
        caption(page, "Revoked. Caps, allowlists, approvals, revocation — enforced by the contract, not by trust")
        page.wait_for_timeout(5500)

        ctx.close()
        browser.close()
    print("recorded")


if __name__ == "__main__":
    main()
