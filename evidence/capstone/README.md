# Capstone — last unit + duplicate payment/refund events

Evidence checklist (ticked ⇒ the file/artifact exists in this folder or the referenced path).

- [x] `test-run-capstone-and-incidents.txt`: 2 buyers/1 unit → one 201 + one 409; 20 buyers/5 units → exactly 5; 5 concurrent identical webhooks → 1 processed; concurrent duplicate refunds → 1
- [x] RCA/fix narrative: docs/incidents/incidents.md (01, 06)
