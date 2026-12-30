# Blockchain-Based Auditing and Watermark Recovery for Agent-to-Agent Workflows

**[Launch A2A Audit ↗](https://dipendrasingh708.github.io/Agent-to-agent-blockchain-audit-and-watermark/)** · [Explore datasets](https://dipendrasingh708.github.io/Agent-to-agent-blockchain-audit-and-watermark/#datasets) · [Run browser checks](https://dipendrasingh708.github.io/Agent-to-agent-blockchain-audit-and-watermark/#tests)

A2A Audit follows a purchase from a buyer to a supplier and a carrier. Three software agents agree on deadlines, sign receipts and check whether the supplier can still request shipping after the buyer withdraws permission. A watermark in the ordering of the supplier’s actions helps identify the supplier when some plans go missing.

[Desktop source](desktop/) · [How it works](#how-it-works) · [Recorded results](#recorded-results) · [Dataset notes](dataset/README.md)

[![Browser dashboard with the three-agent order journey, audit checks and recovery slider](docs/browser-edition.png)](https://dipendrasingh708.github.io/Agent-to-agent-blockchain-audit-and-watermark/)

## Quick start

### Browser edition

Use the **moon** or **sun** in the top-right corner to switch themes. The app follows your device setting until you make a choice, then remembers it in this browser.

On the [live website](https://dipendrasingh708.github.io/Agent-to-agent-blockchain-audit-and-watermark/), choose **Overview → Play walkthrough** to follow a saved order. Choose **Run 24 orders** for a new Ganache audit. The progress panel follows each order through setup, price exchange and verification. Open **Technical details** for receipts and recovery results. **Download results** saves a JSON report before you refresh.

The browser loads Ganache 7.9.2 from jsDelivr on demand and checks its integrity against the desktop dependency. It creates a temporary test chain inside the tab, deploys the three project contracts and checks 17 transaction receipts per order. It uses test accounts without connecting to a wallet or public Ethereum network. The transaction summaries remain in the tab after the temporary chain closes.

| Action | What happens on GitHub Pages |
| --- | --- |
| Run 24 orders | Three browser roles sign and verify handoffs using Web Crypto. Ganache records the plan, checks delegated permissions and verifies revocation. The browser records receipt times in memory. |
| Besu order audit | Replay the 17 transaction references from the saved desktop run. A fresh Java validator requires the desktop app. |
| Project tests and saved evidence | Run browser checks and compare saved summaries. The complete Node.js suite and original journal verification run on desktop. |
| Datasets | Recalculate deadlines from 1,128 delivery times, apply purchase rules to grouped counts and rerun the BFCL watermark experiment from 148 task IDs. |

If the Ganache download is unavailable, **Tests → Run without a blockchain** runs a signed simulation. The result identifies which mode was used.

The static [website files](site/) need no build process. To preview locally, serve the site with `python -m http.server 8000 --bind 127.0.0.1 --directory site` from the repository root and visit [the preview](http://127.0.0.1:8000/).

GitHub Pages serves the root of the `gh-pages` branch. After a Solidity change, run `node export-browser-contracts.mjs` from `desktop/` with the locked dependencies installed. This rebuilds `site/contracts.json`. When publishing an update, copy the contents of `site/` to the publishing branch and keep its `.nojekyll` file.

### A2A Audit 1.2 for Windows

If you have the packaged Windows application, launch `A2A-Audit.exe`, keep its window open and visit [the local dashboard](http://127.0.0.1:8781/). The bundled application stores datasets and results in separate folders.

1. In **Overview**, select a package and choose **Play walkthrough**. Use **Back** and **Next** to step through the order, supplier plan, quote, proof and identity check.
2. Select **Run 24 orders** to start a local Ganache audit. The progress panel follows the current test. Open **Technical details** to inspect the log.
3. Try moving **Plans removed** from 8 to 9 on the recorded 24-package example. Recovery requires at least 16 distinct plans and a unique matching ID.
4. Use **Datasets** to explore the replays and **Tests** to check the evidence or run the one-validator Besu experiment.

### Run from source

The [desktop setup guide](desktop/README.md) describes Node.js, the prepared data directory and optional Besu configuration. The code and synthetic test cases are included here. The Windows runtime bundle and full input datasets are excluded from this repository.

To verify the included anonymized benchmark cases with Node.js, run this command from the repository root.

```sh
node desktop/verify-benchmarks.mjs
```

## How it works

```mermaid
flowchart LR
    Buyer -->|Purchase request| Supplier
    Supplier -->|Shipping request| Carrier
    Supplier -->|Plan and audit commitments| Chain["Local Ethereum ledger"]
    Journal["Signed purchase and shipping evidence"] --> Reviewer
    Chain -->|Commitment verification| Reviewer
    Store["Independent receiver storage records"] -->|Recorded receipt times| Reviewer
    Reviewer -->|Audit and watermark results| Dashboard
```

| Feature | What the prototype checks |
| --- | --- |
| Blockchain audit commitments | Checks that the signed plan and audit records match commitments on the test chain. |
| Delegation and revocation | Verifies that revoking the purchase grant also disables its delegated shipping grant. |
| Planning watermark | Encodes a supplier ID across the order of actions in signed plans. |
| Watermark recovery | Recovers the supplier ID when enough distinct plans survive and identify a unique match. |
| Joint acceptance | Verifies that both parties signed the task terms and deadline for each handoff. |
| Receiver acknowledgment | Checks that the receiver’s signed acknowledgment matches the provider’s outcome. |
| Missing outcome reports | Identifies the affected handoff when both outcome reports are missing at the deadline. |
| Independent receipt timing | Uses the independently observed storage time to assess whether the expected result arrived on time. |

## Recorded results

| Evaluation | Result |
| --- | --- |
| Regression suite | 61 of 61 tests passed. |
| Ganache and four-validator Besu | In each 24-package run, the supplier ID was recovered with 16 plans remaining. |
| OCEL delivery replay | 1,128 packages checked using a 48-hour deadline. 964 were on time and 164 were late. |
| Berkeley BFCL recovery replay | Using 148 held-out tasks and 1,000 trials per loss level, the ID was recovered in 999 trials at 80% random plan loss and 421 trials at 90% loss. |
| BPI Challenge 2019 receipt audit | Of 251,734 purchase items, 6,608 had unresolved missing goods receipts after applying the receipt rules. |

The local agents use simulated quotes and deadlines. The watermark is an eight-bit experiment label. BPI results count rules-based decisions. The [dataset notes](dataset/README.md), [test log](A2A%20Audit/results/validation/test-results.txt), and [feature report](A2A%20Audit/results/Feature-report.html) describe the inputs and evaluation.

## Repository layout

| Location | Contents |
| --- | --- |
| [site/](site/) | Interactive browser simulation and curated experiment summaries |
| [desktop/](desktop/) | Local application, agents, smart contracts, data checks and regression tests |
| [dataset/](dataset/) | Dataset sources and preparation notes |
| [A2A Audit/](A2A%20Audit/) | Historical experiment notes and evaluation reports |
| [docs/](docs/) | Dashboard screenshots |

Keep local chain databases, generated development keys and personal experiment logs outside the checkout.
