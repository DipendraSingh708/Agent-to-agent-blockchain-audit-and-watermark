# A2A feature validation

Open [the eight-feature report](results/Feature-report.html) for the recorded experiment. In the [localhost dashboard](http://127.0.0.1:8770/#features), select **All 8 features**, choose a network, and inspect one package. The buttons start local checks. The selectors show results from completed experiments.

## Scope of each workbook feature

| Row | Mechanism | What to inspect |
| --- | --- | --- |
| 4 | The reviewer compares two gateway event roots and a planning commitment with Ethereum. | In the package details, inspect the transaction hash, block and gas. The journal contains the signed plan. |
| 5 | The Buyer authorizes a purchase and the Supplier delegates shipping. Revoking the parent disables the child. | A new gateway operation is blocked. A new planning commitment also reverts under the revoked grant. |
| 6 | Each Supplier prices the package and requests shipping in a keyed order. The Supplier signs the completed order of actions. | Select different packages to compare the two possible orders. |
| 7 | Each exchange yields one binary equation about an 8-bit experiment ID. Recovery requires a unique ID and at least 16 different records. | On a 24-package run, compare removal of eight and nine records. The wrong-key results remain in the JSON. |
| 8 | Both parties sign a task, challenge, deadline, grant and identity binding. | Each hop has one acceptance and two signatures. |
| 9 | The requester verifies the result, stores it and signs an acknowledgment matching the provider's outcome. | The Supplier acknowledges delivery and the Buyer acknowledges purchase. |
| 10 | The reviewer evaluates each hop before and exactly at its deadline. | Hiding one result permits single-party recovery. Hiding both identifies purchase as hop 0 or shipping as hop 1. |
| 11 | The supervisor observes service state outside the agent processes. It writes the received signed result durably, reads it back and signs a time record associated with the accepted attempt. | Timeliness uses the completed write. An independent read may occur later. Missing records remain unresolved, malformed evidence is invalid. |

**Trust boundary.** The observer and agents run on one PC. The supervisor, its clock and the original session inventory are trusted. Keys are ephemeral. An 8-bit ID labels the experiment and does not authenticate an agent. A commitment binds a submitted order and cannot establish that an unobserved real-world action occurred.

## Reproduce in the original prototype workspace

The commands below run from the full local research workspace, which includes the `A2A Audit` folder and earlier prototypes. This GitHub folder contains the recorded reports. Use the [desktop setup guide](../desktop/README.md) to run the application from this repository.

Use PowerShell with Node 26 and the existing dependencies under Prototype 2. Run jobs sequentially. Each new Ganache run creates a timestamped result directory. No paid API or external tool execution is needed.

1. Start the interface if it is offline.

   ```powershell
   node ".\Web app interface\server.mjs"
   ```

   The **All 8 features** tab serves the latest completed report for each network. Run `node "A2A Audit/verify-dashboard.mjs"` in a second terminal to check the feature results, the saved Prototype 4 watermark sweep and all three legacy workflow scenarios.

2. In a second terminal, check every prototype and the 15 audit boundaries.

   ```powershell
   $env:UWS_USE_FALLBACK = '1'
   node --test --test-concurrency=1 delivery-prototype/*.test.mjs prototype2/scripts/verify-datasets.test.mjs prototype2/test/*.test.mjs prototype3/test/*.test.mjs prototype4/test/*.test.mjs prototype5/test/*.test.mjs "A2A Audit/test/*.test.mjs" 2>&1 | Tee-Object -FilePath 'A2A Audit/results/validation/test-results.txt'
   node validation/boundaries.mjs
   ```

3. Run the live dataset experiment on Ganache and replay the service deadlines.

   ```powershell
   node "A2A Audit/run.mjs" ganache 24
   node "A2A Audit/service-replay.mjs"
   node "A2A Audit/verify-saved.mjs"
   ```

   The live run samples 24 evenly spaced records from 1,128 OCEL packages. The package ID and number of constituent orders determine the purchase input. Prices of 150 plus 25 shipping per order, region and the ten-minute live deadlines are experimental fixtures. Each package gets its own session, contracts and 17 transactions. One run uses one watermark key across its sessions. The script checks live Ethereum state before including a signed trace in the recovery pool. A missing or invalid commitment fails that run. The loss sweep then removes complete records from the start of the verified pool. The offline verifier checks journals, proofs and package mapping without reusing secret keys.

   The service replay separately uses dispatch and delivery timestamps to simulate the store clock for all 1,128 packages. Its 48-hour deadline matches the historical replay rule. Signatures and storage events are generated locally. These historical rows do not represent new Ethereum transactions.

4. Evaluate the independent reference tasks and check legacy datasets.

   ```powershell
   node "A2A Audit/external-benchmark.mjs"
   node verify-phase3.mjs
   node validation/reproduce.mjs raw --feature-check
   foreach ($seed in 101,202,303) { node validation/reproduce.mjs $seed --feature-check }
   ```

   See [BFCL task selection](../dataset/BFCL%20V4%20(2025)/README.md) and [ToolBench examples](../dataset/ToolBench%20(2023)/README.md). The Berkeley benchmark reorders reference calls, with no external calls or language model. It uses deterministic public test fixtures. The same 148 held-out tasks recur across trials. Confidence intervals cover repeated loss and embedding draws conditional on those tasks. The ToolBench integrity test is limited to the published examples.

   The strict historical comparator exits with code 1 for any difference, including EVM gas. Review the files in `results/validation`. The summary generator permits only documented gas-only changes and rejects any changed case log or classification. The original reports remain separate.

5. Run Besu on the local development network. Use one topology at a time. In a separate terminal start the node launcher and wait for block production.

   ```powershell
   node prototype3/besu/run.mjs single
   ```

   In the test terminal, run the single-package smoke test and stop that launcher.

   ```powershell
   node "A2A Audit/run.mjs" single 1
   node prototype3/besu/run.mjs single stop
   ```

   Once it stops, launch four validators with `node prototype3/besu/run.mjs four` in the separate terminal. Then run the following commands in the test terminal.

   ```powershell
   node "A2A Audit/run.mjs" four 24
   node "A2A Audit/verify-besu.mjs" four
   node prototype3/besu/run.mjs four stop
   ```

   Restart the four validators using the same launcher and run the read-only verification again. Stop the launcher after verification.

   ```powershell
   node "A2A Audit/verify-besu.mjs" four
   node prototype3/besu/run.mjs four stop
   node "A2A Audit/verify-saved.mjs"
   node "A2A Audit/report.mjs"
   ```

   The report selects the most recent completed run per network. A directory without a final report is incomplete. The network check must match the selected Besu run ID. The HTML report combines recorded evidence from all the steps above. The local blockchain results apply to the tested setup only.
