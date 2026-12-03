# Incident report: insider on the DMZ probes the database and scans the API

**Date:** 2026-10-29 (UTC) **Exercise:** `scripts/vm/attack-runs.sh` runs 1-2
**Source:** kali-01, 10.20.10.66 (DMZ) **Rules:** R3 (direct Postgres), R2 (port scan), both auto for the run
**Evidence:** full packet capture from the mirror port, timeline, alert log, SOC page screenshots

## What happened - from the packets

| UTC | Packets show |
|---|---|
| 23:56:43.6 | kali-01 pings its gateway: answered (it can route) |
| **23:56:46.057** | **one TCP SYN kali-01 -> db-01 (10.20.30.30) :5432**. No reply - R1's zones never let the DMZ reach DATA |
| 23:56:53.458 | last answered ping |
| **23:56:54.022** | **first unanswered ping: kali-01 is cut off at R1** (7.97 s after the database attempt) |
| 23:57:16.9 | pings answered again (the exercise unblocked it before run 2) |
| **23:57:22.112** | **port scan of api-01 (10.20.20.20) starts**: 201 ports (1-200 + 3000), SYN only |
| 23:57:29.7 | the 20th distinct port is probed |
| 23:57:39.163 | last answered ping |
| **23:57:39.765** | **first unanswered ping: cut off again** (17.65 s after the scan started) |
| 23:57:48.641 | last scan SYN - the scanner kept sending into the block for 9 s |

**What was touched:** db-01:5432 once; api-01 on 201 ports. **What was obtained: nothing.** Not a single packet came back from the APP or DATA tier to kali-01 during the whole window - the R1 zone rules (the firewall build) already refuse DMZ -> DATA and DMZ -> APP except web-01 -> api-01:3000. The block added the second layer: after it, kali-01 could not reach *anything*, including web-01's gateway path.

**Done before containment:** the database probe (1 packet) and the first ~17 s of the scan (roughly 120 of 201 ports). Both learned nothing.

## Comparison with the alert log (done after the reconstruction)

| | Packets | Alert log / responder | Match? |
|---|---|---|---|
| DB attempt | SYN 23:56:46.057 | R3 incident 23:56:46.161 | yes (+0.10 s) |
| DB containment | effective by 23:56:54.0 (8.0 s) | MTTC 18.22 s (block + read-back 17.71 s) | **different, explained** |
| Scan start | 23:57:22.112 | R2 incident 23:57:30.080 | yes - the alert fired on the 20th distinct port (23:57:29.7), exactly its threshold |
| Scan containment | effective by 23:57:39.8 (17.7 s from scan start, 9.7 s after the alert) | MTTC 16.63 s from the alert | **different, explained** |

**Finding 1 - the block works before the responder says so.** In both runs the attacker lost the network 6-10 s before the responder's "contained" time. The responder only counts a block once it has *read it back* from R1 (VyOS commit, then a confirming query), and that read-back is the slowest part. So the MTTC we report is conservative: it is "confirmed contained", not "contained". Both numbers belong in the report.

**Finding 2 - the scan kept going after the block.** 9 s of SYNs after kali-01 was cut off. Expected (a scanner does not know it is blocked) and harmless, but it means "scan stopped" can never be the containment signal - only "attacker can no longer reach anything" is.

**Not detected (by design):** the unanswered pings. They are the most precise containment timer we have, but they are the exercise's own probe, not attacker behaviour.

## Recovery (MTTR)

No legitimate user lost service: the only blocked address was the attacker's. Had 10.20.10.66 been an innocent machine, it would have been cut off for the block's TTL (**60 min**) unless an admin unblocked it from the console. For an IP block, MTTR for a false positive = time to an admin's Unblock, else 60 min.

## Lessons

- Segmentation did the real work; the responder made it total. Report both.
- Keep two clocks: attacker-side (packets) and confirmed (read-back).
