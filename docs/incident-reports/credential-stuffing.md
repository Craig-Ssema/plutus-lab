# Incident report: password guessing from the DMZ

**Date:** 2026-10-29 (UTC) **Exercise:** `scripts/vm/attack-runs.sh` run 3 **Source:** kali-01, 10.20.10.66 **Rule:** R4 (auto for the run)
**Evidence:** full packet capture of the run, timeline built from it

## What happened - from the packets

kali-01 talks to web-01 on the same VLAN, so its own requests never cross the router and are not in the capture. What *is* captured is web-01 forwarding each request to api-01, with the client address nginx adds (`X-Real-IP: 10.20.10.66`) - that header is how the attacker is identified in the packets.

| UTC | Request (seen web-01 -> api-01) | API answer |
|---|---|---|
| 23:58:03.998, 23:58:04.109 | 2 sign-ins | 401 (wrong password) - the "two typos 90 s earlier" |
| 23:59:43.569 - 43.970 | 4 sign-ins, different accounts | 401 x4 |
| **23:59:44.129** | 5th sign-in | **429 - blocked** |
| 23:59:44.209, 44.406 | 2 more | 429 |
| 00:02:27.825 | a later sign-in from the same address | **429 - still blocked** |

**What was obtained:** nothing - 6 wrong guesses, 0 successful sign-ins. **Done before containment:** 4 guesses in the burst (plus 2 earlier ones below any threshold).

## Comparison with the alert log

R4 incident at 23:59:43.903 (0.33 s after the burst began); responder MTTC 0.50 s (block_login_ip, confirmed on read-back). Packets: last 401 at 43.970, first 429 at 44.129. **Timeline matches.**

## Recovery (MTTR) - the finding

The 00:02:27 sign-in was mallory starting the next exercise from the same machine. It was refused because the R4 block was **still in force** - correctly, since it is the same address, but it shows the cost: an R4 block refuses *every* sign-in from that address for 15 minutes (it lasted ~9 min here only because the API was restarted).

- Real world: a dorm, office or phone carrier puts many people behind one address. One guesser would lock all of them out for 15 min.
- **MTTR for an innocent user behind a blocked address: up to 15 min**, unless an admin lifts it. The account itself is never locked (by design: an account lock would let anyone lock out anyone).
- Possible improvement: shorter first block that grows on repeat, and an "unblock address" button in the console for R4 (today only R1/FW1 blocks have one).
