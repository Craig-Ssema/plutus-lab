# Decision 0001 - Enforce at two network layers, plus the application

**Status:** Accepted · **Date:** 2026-09-11

## Context

A single perimeter firewall is castle-and-moat: once an attacker is inside, the
whole interior is flat. The modern assumption is that the perimeter has already
failed, so the question becomes what a compromise can reach, not whether one
happens.

Separately: network controls reason about addresses and ports. That makes them
the right instrument against an attacker with no credentials, and the wrong one
against an attacker holding a valid session.

## Decision

Three enforcement points across two domains.

| Point | Domain | Catches |
|---|---|---|
| ASAv - perimeter, stateful | network | unauthenticated external attackers |
| R1 zone-based firewall - east-west | network | lateral movement after a tier falls |
| Plutus authorisation + security events | application | authenticated insiders |

The governing principle: **match the control to the layer at which the
adversary has identity.**

## Consequences

**Gained.** Defence in depth that is real rather than nominal - two network
technologies with different failure modes, plus a domain no firewall covers.
The paired demonstration (one attack the network stops, one it is blind to) is
the intellectual centre of the project.

**Cost.** More configuration surface and more to keep consistent.

**Depth is not uniform.** The application layer shares fate with the
application: if `api-01` is compromised via remote code execution, the authz
layer and its database credentials fall together. Depth against a network
attacker is genuine; depth against application-level RCE is thinner. State
this rather than let a reviewer find it.

**Independence requirement.** Layers only count if they fail independently.
ASAv and R1 must not share administrative credentials or a management path  - 
otherwise one credential compromise takes both, and three layers are really
one wearing three hats.

**Availability tension.** Automated enforcement is an availability risk by
construction: a false positive shuns a legitimate user. Mitigated by dry-run
mode, an allowlist, and an approval toggle - and measured, by reporting false
positive rate alongside MTTC rather than quietly optimising one.

## Alternatives rejected

**Stateless router ACLs only, no zone-based firewall.** Simpler and closer to
the CCNA syllabus, but stateless filtering needs `permit tcp any any
established` for return traffic and provides no inspection. Zone-based policy
is the right control.

**A second ASAv for stateful east-west inspection.** Architecturally the best
answer, and ruled out by the 16 GB memory budget. This is the first upgrade if
a 32 GB machine becomes available.
