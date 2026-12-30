# A2A Audit 1.2 · local application

This is the source for the animated order walkthrough and local experiment runner. The server listens on the loopback interface. It runs Node.js jobs, reads a prepared dataset folder and saves results locally.

Use the **moon** or **sun** in the top-right corner to switch themes. The app follows your device setting until you make a choice, then remembers it in this browser.

## Run from source

Use Node.js 26 and npm. Open a terminal in `desktop`. Set `A2A_HOME` to a writable folder outside the checkout containing the `datasets` and `results` folders from the Windows application. Use a copy if you want to keep your current experiment summaries unchanged.

```powershell
$env:A2A_HOME = 'D:\A2A-Audit'
npm.cmd ci
npm.cmd start
```

Open [the local dashboard](http://127.0.0.1:8781/). If the Windows application is running, set `$env:A2A_PRODUCT_PORT = '8782'` before starting and open [the alternate address](http://127.0.0.1:8782/). Stop the server with **Ctrl+C** after active tests finish.

In a second terminal with the same `A2A_HOME`, run `npm.cmd test` for the full regression suite. To check the included anonymous replay cases alone, run `node verify-benchmarks.mjs`. That command works with Node.js alone.

## What is included

The source includes the dashboard, agents, contracts, tests, replay metrics and signed synthetic test fixtures. Each case in `baselines/*-cases.json` is an index into the corresponding pattern table. Its position across the three seeds preserves the example’s split without using source IDs or timestamps.

The full datasets, saved user runs, installed dependencies and Windows binaries are excluded. The experiment runner expects the following files and folders beneath `A2A_HOME`.

- `datasets/BFCL V4 (2025)` and `datasets/ToolBench (2023)` hold task fixtures with their manifests.
- `datasets/delivery_audit_events (2026).csv` and `datasets/om_multihop_chains (2026).csv` supply the delivery and order records.
- `datasets/purchasing` contains the prepared BPI 2019, multi-hop and procure-to-pay tables.
- `results/live` contains saved network runs. `results/external` and `results/validation` hold benchmark summaries. For a new results folder, first run **Run 24 orders** and the three dataset jobs before using **Dashboard checks**.

## Optional Besu check

Ganache runs in memory. For the separate Besu test, install Java 21 and Hyperledger Besu 24.12.2, then set `A2A_BESU_HOME` to the absolute path of the Besu directory containing `lib`. Set `A2A_JAVA` to the full Java executable path if `java` is unavailable on PATH. Keep local ports 8545 and 30303 free. Test keys and chain state default to `.a2a-audit/network` in your home directory. Use `A2A_STATE` to override the directory and keep it private.
