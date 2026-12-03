# Incident report: someone signs in with a stolen but valid password

**Date:** 2026-10-30/31 (UTC) **Exercise:** two runs, before and after the fix (`scripts/run-stolen-credentials-test.ps1`) **Attacker:** kali-01 (DMZ, 10.20.10.66) with the victim's real password **Victims:** alice (run 1), bob (run 2) **Rule:** none in run 1; R9 "sign-in from a new place" in run 2 (approve)
**Evidence:** packet captures of both runs, timeline, script output, SOC page screenshots

## The scenario

The attacker already has the victim's password (phishing, a reused password from another site's leak). They sign in normally, from an address the firewalls allow, and only do things the victim is allowed to do. No signature can catch this: every request is correct. The the routing build VPN would make it harder still (a trusted internal address); this test is without it.

## What happened - from the packets

Both runs did the same thing, in about 8 seconds:

| Step | Run 1 (alice) | Run 2 (bob) |
|---|---|---|
| Sign in with the real password | 23:04:42.960 -> 200 | 00:02:54.427 -> 200 |
| Read profile, portfolio, orders, sign-in history, DM inbox | 23:04:45 - 23:04:56 | 00:02:54 - 00:03:00 |
| Create an API key (`POST /api/me/keys`) | 23:04:59.051 -> 201 | 00:03:02.127 -> 201 |
| Use the key (`/v1/portfolio`) | 23:04:59.280 -> 200 | 00:03:02.281 -> 200 |
| **After containment:** old session | 23:05:34.319 -> 401 | 00:03:45.241 -> 401 |
| **After containment:** the API key | 23:05:34.419 -> **200** | 00:03:45.385 -> **401** |
| **After containment:** sign in again | 23:05:34.543 -> **200** | 00:03:45.501 -> **403** |

**What was obtained (both runs):** the victim's portfolio, order history, sign-in history and DM inbox, all before any containment. **What was kept:** in run 1, a working API key and a working password after "containment"; in run 2, nothing.

## Comparison with the alert log

| | Run 1 | Run 2 |
|---|---|---|
| Incidents | **0** | R9 high, 0.65 s after the sign-in |
| Audit trail | **0 rows** - neither the sign-in nor the new key was recorded | `auth.new_source`, `auth.login_ok`, `apikey.created` |
| Containment | analyst revoked sessions by hand (today's playbook) | `lock_account`, approved in the SOC console |
| Detect -> approve -> done | - | 46.1 s waiting for a person, action 0.19 s; MTTC 47.48 s |

The packets show more than the alert log in both runs: the five reads appear only in the capture. The app records refused reads (R6), not allowed ones, so the alert side can say *that* the account was taken over but not *what was read*. For that question the capture is the only witness - which is the point of keeping it.

## Findings

1. **No detection for an active account (fixed).** The only behavioural rule for stolen logins (R5) watched accounts unused for 30 days. A correct sign-in sent no event at all. Fix: the app checks the account's own sign-in history and reports a sign-in from an address it has not used in 30 days (`auth.new_source`, rule **R9**). "High" when the account is also in use from its usual address in the last 15 minutes.
2. **No audit trail (fixed).** Successful sign-ins and new API keys were not recorded. Both are now audited and sent to mon-01.
3. **Containment left two ways back in (fixed).** Signing the account out did not touch the API key or the password. Now `revoke_sessions` (R5, R6) also revokes the account's API keys, and R9's `lock_account` additionally makes the old password stop working until an admin sets a new one (`scripts/reset-password.ps1`). Read back after every action: run 2 "changed 59, confirmed on read-back".
4. **The data was gone before anyone could act (not fixed - a limit of detect-and-respond).** In run 2 everything was read within 8 s; the lock came at 47 s, because R9 waits for a person (a real user on a new Wi-Fi trips it too, so it must not lock accounts by itself). R9 stopped the attacker from *staying*, not from *looking*. Only a check at sign-in time stops the first look - for example a one-time code to the owner when the place is new (MFA, on the "later" list).
5. **One undetected visit teaches the baseline (found by accident).** Run 1's successful sign-in put 10.20.10.66 into alice's history, so for the next 30 days R9 treats the attacker's address as one of alice's usual places. Run 2 had to use bob for that reason. Mitigation, not built: don't count a sign-in as "usual" until its session ended without an incident, or until the owner confirms it.
6. **"In use elsewhere" was the test harness.** Run 2 rated high because bob had a session from 10.20.40.5 in the last 15 minutes - the deploy's own smoke test, not a real user. The logic is right; the reason in this run was artificial.
7. **Addresses are a weak signal outside the lab.** In the lab every real user arrives from 10.20.40.5, so a new address is rare and meaningful. On the internet, phones change address all the time; R9 would fire often. That is why it waits for a person, and why it is medium unless the owner is active at the same time.

## Recovery (MTTR)

bob was locked at 00:03:42 and could sign in again at 00:31:29 (admin reset, then a normal sign-in from his usual address: 200). **MTTR 27 min 47 s**, almost all of it a bug in the first version of the reset tool (it needed the server's settings to load; rewritten to hash and update in one database transaction). The real-world number is "as long as it takes an admin to reach the owner by phone or in person", by design: the new password must not go through the channel the attacker may control.

## Note on evidence integrity

The new events go to mon-01 the moment they are written, like the other app events, and the capture lives on mon-01. The DMZ cannot reach the management network, so an attacker on the web tier cannot erase either record. One gap: the reset tool writes its `auth.password_reset` row straight into the database, so that one event is in the audit table but is not shipped to mon-01.
