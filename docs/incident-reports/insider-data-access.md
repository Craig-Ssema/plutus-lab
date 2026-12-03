# Incident report: a signed-in user reads other users' portfolios

**Date:** 2026-10-29/30 (UTC) **Exercise:** `scripts/run-insider-demo.ps1` **Actor:** mallory, a legitimate account, from kali-01 **Rule:** R6 (auto for the run)
**Evidence:** full packet capture, timeline, SOC page screenshot

## What happened - from the packets

| UTC | Request (web-01 -> api-01, X-Real-IP 10.20.10.66) | API answer |
|---|---|---|
| 00:02:27.825 | first attempt to sign in | 429 - still blocked by the earlier R4 block (see the credential-stuffing report) |
| 00:08:41.284 | sign in (after the API was restarted) | 200 |
| 00:08:41.851 | her own positions | 200 |
| **00:08:45.046** | **alice's positions** | **403 - refused** |
| 00:08:47.239 | bob's positions | **401 - signed out** |
| 00:08:49.374 | dormant's positions | 401 |
| 00:08:51.737 | `/api/me` | 401 |

**What was obtained:** her own positions only. **0 records of anyone else.** **Done before containment:** one refused request.

## Comparison with the alert log

R6 incident 00:08:45.108 (0.06 s after the 403); responder MTTC 0.63 s (revoke_sessions, confirmed on read-back); the packets show her very next request, 2.2 s later, already signed out. **Timeline matches.**

0.63 s against 0.18 s in the same test earlier that day: pickup was 0.49 s (the responder polls every 0.5 s and the API had just restarted). Still well inside the gap between her requests.

## Recovery (MTTR)

Nothing to restore for other users - nobody else was affected. mallory's account is not locked; she can sign in again (and would be caught again). If R6 ever fired on an honest user, MTTR = one sign-in.

## Note on evidence integrity

Every request above was also logged by api-01 and shipped to mon-01 as it happened (syslog), and the capture lives on mon-01 too. The DMZ cannot reach the management network, so a compromised web tier cannot erase either record. That is a separation-of-duties control in the network design, not a policy.
