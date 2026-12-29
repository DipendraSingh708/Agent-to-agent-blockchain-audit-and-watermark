# Agent-to-agent-blockchain-audit-and-watermark
Blockchain-based auditing and watermark recovery for agent-to-agent workflows. The project verifies delegated permissions, signed handoffs, and delivery deadlines, and recovers agent identifiers from incomplete planning records. Includes a local dashboard tested on Ganache and Hyperledger Besu.

A2A Audit is a research prototype for verifying delegated work between software agents. It records audit commitments on a local Ethereum network, checks whether each receiver stored the expected result by its deadline, and recovers a supplier’s watermark from surviving planning records.

[Quick start](#quick-start) · [How it works](#how-it-works) · [Results](#recorded-results) · [Research paper](#research-paper)

![A2A Audit dashboard showing the order journey, eight audit checks, the watermark recovery slider, and missing receipt evidence](docs/dashboard.png)

## Quick start

### Windows application

Open [A2A Audit.exe](final%20product/A2A%20Audit.exe) with its accompanying `app` folder beside it. The full Windows bundle includes the runtime and prepared datasets. Keep the launcher window open and visit [http://127.0.0.1:8780](http://127.0.0.1:8780/).

1. In **Overview**, select a saved run and package to inspect the evidence for each check. Click **Run 24 orders** to start a fresh Ganache audit.
2. Move **Plans removed** from **8** to **9** on a 24-package run. The first setting leaves 16 plans and recovers the ID. The second leaves 15 plans and flags insufficient evidence.
3. Under **Missing receipts**, choose a handoff to see how the reviewer uses the receiver’s independently observed storage record.
4. Use **Datasets** to explore the replays and ROC curve, and **Tests** to run the regression suite or the one-package Besu check. Use **Download results** to export the latest reports as JSON.

### Run an experiment from source

Use PowerShell with Node.js 26 and npm. From the repository root, install the locked dependencies and run the 24-package test.

```powershell
npm.cmd ci --prefix prototype2
node prototype6/run.mjs ganache 24
node prototype6/verify-saved.mjs
```

New completed runs go to `prototype6/results/live/`. For the full evaluation commands, including the four-validator Besu setup, see the [reproduction guide](prototype6/README.md).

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

The local agents use simulated quotes and deadlines. The watermark is an eight-bit experiment label. BPI results count rules-based decisions. The [dataset notes](dataset/README.md), [test log](prototype6/results/validation/test-results.txt), and [feature report](prototype6/results/Feature-report.html) describe the inputs and evaluation.

## Repository layout

| Location | Contents |
| --- | --- |
| [final product/](final%20product/) | Windows launcher, dashboard, and packaged engine. |
| [prototype2/](prototype2/) | Smart contracts, Node.js dependencies, and benchmark inputs. |
| [prototype3/](prototype3/) | Local agent workflow, signed evidence, and Besu setup. |
| [prototype4/](prototype4/), [prototype5/](prototype5/), [prototype6/](prototype6/) | Planning watermark, recovery, and full workflow evaluation. |
| [dataset/](dataset/) | Prepared datasets and source notes. |

Besu generates local chain state and development keys in `.local/`. Keep these files out of Git.

## Research paper

[Read the IEEE-format manuscript](output/pdf/Blockchain-Based%20Auditing%20and%20Watermark%20Recovery%20for%20Agent-to-Agent%20Workflows.pdf) · [LaTeX source](research%20paper/IEEE/main.tex) · [Overleaf bundle](research%20paper/IEEE/A2A-IEEE-Overleaf.zip)
