# Time to contain

How long it takes from the start of an attack until the attacker is actually cut off, measured in the GNS3 lab
(one laptop, emulated links). Each run is timed twice: by the responder (`responder.py report`) and from the
attacker's side or a full packet capture.

## False positives

600 s benign run with the responder in **auto** for every rule that allows it (R1-R6; R7 and R9 are
approve-only): 8 normal users, 2 of them from the DMZ, 1,199 requests, 43 trades in 3 duels, logouts and
mistyped passwords. **0 containment actions** against them.

## Results

| Attack | Rule | Responder MTTC | Attacker cut off (from packets) | Data obtained |
|---|---|---|---|---|
| kali-01 connects to db-01:5432 | R3 | 18.2 s | 8.0 s | nothing |
| kali-01 port-scans api-01 | R2 | 16.6 s from alert | 9.7 s after alert | nothing (0 replies) |
| Credential stuffing through web-01 | R4 | 0.5 s | 5th attempt refused | 0 sign-ins |
| Wash trading between two accounts | R7 (approve) | 26.3 s, 25.6 s of it the admin | next orders refused 0.35 s after approval | 6 orders, removed by suspension |
| Insider reads another user's data | R6 | 0.6 s | next request already signed out | 0 records |
| Sign-in with stolen but valid password | R9 (approve) | 47.5 s, 46.1 s of it the admin | session, API key and password all refused | what was read in the first 8 s |
| Outside scan through FW1 | FW1 alias | 5.6-5.9 s | 5.3-6.5 s | nothing |

## Which part takes the time

- **Network blocks:** detection takes under 0.5 s. The rest is the VyOS commit on R1 (10-20 s, it reloads
  the firewall). FW1's API applies in 1-2 s, which is why the outside scan is the fastest network case.
- **Application:** about 1 s end to end. Detection waits on the attacker's own pace (credential stuffing opens
  an incident on the 5th distinct account).
- **Approval rules:** the human is almost the whole number. That's the argument for letting well-understood
  rules run automatically once their false-positive rate is known.

## What went wrong along the way

1. **MTTC counted unrelated evidence.** One run reported 267 s because the incident's earliest event was a
   different user's typo from the same address. Now measured from the start of the current episode
   (events at most 60 s apart).
2. **Half a pair contained.** Wash trading needs two accounts, but only the one that tripped the rule was
   suspended. The partner is now passed to the responder and both are suspended.
3. **Stolen credentials weren't detected at all** in the first run: the API key and password still worked after
   the analyst revoked the sessions. R9 (sign-in from a new place) and the lock + key revocation fixed that.
4. **A database outage signed everyone out**, because the API answered "can't check the session" as 401. It now
   answers 503 and the browser keeps the session.
5. **A broken test looked like a false positive.** Test accounts collided with an earlier run, every login failed
   and R4 (correctly) acted. The test now stops if sign-up fails.

## Known gaps

- With R6 on auto, a single cross-user read signs the user out. Right for an IDOR probe, harsh for a curious
  user editing a URL.
