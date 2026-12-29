# A2A evaluation datasets

This folder contains verified copies of the prepared inputs and supporting datasets used in the prototype evaluations.

| Files | Use |
| --- | --- |
| delivery_audit_events (2026).csv | Delivery replay input. |
| om_multihop_chains (2026).csv | Multi-hop order-management replay input. |
| p2p_chains (2026).csv, p2p_audit_events (2026).csv | Procure-to-pay chain replay and supporting events. |
| bpi2019_benchmark (2026).csv, bpi2019_audit_events (2026).csv, bpi2019_po_rules (2026).csv, bpi2019_summary (2026).json | BPI Challenge 2019 benchmark inputs, receipt-policy data and summary. |

The runners read their existing working copies in [delivery-prototype](../delivery-prototype) and [prototype2/data](../prototype2/data). Raw source logs and SQLite databases are in [data/raw](../data/raw). See the [Phase 3 evaluation and reproduction commands](../Phase-3-results.md).

These files support replay evaluation of the audit checker. The replays assign scenarios to source records and use simulation labels. BPI real-world false-positive and false-negative rates remain unmeasured.

The year in parentheses is the local creation year of the original prepared evaluation file. Source publication dates are separate.
