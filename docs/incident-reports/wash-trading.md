# Incident report: two accounts wash-trade in a duel

**Date:** 2026-10-29 (UTC) **Exercise:** `scripts/vm/attack-runs.sh` run 4 **Rule:** R7 (approve - a person must confirm)
**Evidence:** full packet capture, timeline, SOC page screenshot

## What happened - from the packets

The two trading accounts were driven from the GNS3 VM, so their requests reach web-01 from the management path (10.20.40.5) and are forwarded to api-01.

| UTC | Packets show |
|---|---|
| 23:59:59.403 - 00:00:08.359 | **6 orders** into competition `3f0f1c0d…` - all **201 (filled)** |
| 00:00:07.282 | *(alert side: R7 incident after the 5th order)* |
| 00:00:33.038 | an admin's `POST /api/admin/responder/command` - the approval |
| 00:00:33.382, 33.457 | **mon-01 -> api-01 `POST /internal/contain` x2** (one per account in the pair) - 200 |
| **00:00:33.784, 34.025** | next orders - **400 (refused, entries suspended)** |

**What was obtained:** 6 filled orders between the two accounts, i.e. whatever standings gain those trades produced; suspending both entries removes it from the competition. **Done before containment:** all 6 orders; 1 of them after detection, while waiting for the admin.

## Comparison with the alert log

Incident 00:00:07.282; responder: machine 0.64 s, plus **25.6 s waiting for the admin**, MTTC 26.25 s. The packets show the same approval at 00:00:33.0 and the contain calls 0.35 s later. **Timeline matches**, including the human wait.

## Finding - attribution in the packets

The traders, my screenshot tool (signing in as admin to photograph the SOC page) and the admin console all reach web-01 from **the same address, 10.20.40.5**, the management path. In the capture they are indistinguishable by address; only the account ids in the requests separate them. In a real investigation that is the difference between "the admin did it" and "two users did it". Fix options: a separate address for analyst tools, or keep the account id in nginx's access log next to the address.

## Recovery (MTTR)

The two accounts keep working; only their entries in this competition stay suspended **until an admin reviews** them - MTTR is a human decision by design (R7 is never automatic). No other user is affected.
