# Decision 0002 — Firewall and platform selection

**Status:** Accepted (revised 2026-09-12) · **Supersedes:** the original
ASAv-based decision below

---

## Context

The lab runs on one workstation with **16 GB RAM**. The firewall is the largest
line item in the memory budget, and the network images are the only components
that can't be produced locally.

**Original decision (2026-09-11):** ASAv at the perimeter. FTDv was excluded on
memory grounds — it needs roughly 16 GB for itself, consuming the entire host,
while ASAv5/ASAv10 run in **2 GB with 1 vCPU**
([Cisco ASAv Getting Started Guide](https://www.cisco.com/c/en/us/td/docs/security/asa/asa918/asav/getting-started/asav-918-gsg/asav_intro.html)).
Note ASAv resource allocation cannot be changed after deployment.

**What changed:** the advisor confirmed on 2026-09-12 that NAU's Networking
Academy affiliation does **not** provide CML or the IOSv / IOSvL2 / ASAv
images. The fallback documented in the original ADR is now the live path.

## Options considered

| Option | Cost | Verdict |
|---|---|---|
| CML Free tier | free | **Rejected** — 5-node cap; topology needs 9 |
| CML Personal | ~$199/yr, 20 nodes | Viable if Cisco CLI is worth the spend |
| Free multi-vendor stack | free | **Chosen** |
| Unofficial image repositories | free | **Rejected — see below** |

## Decision

Build on a **free, legitimately obtained multi-vendor stack**:

| Role | Platform | Licensing |
|---|---|---|
| Edge firewall | **OPNsense** | open source |
| Internal router + zone firewall | **VyOS** | open source (rolling release) |
| Switch | **Arista vEOS** | free, arista.com registration |
| Hosts | **Docker** in the GNS3 VM | open source |

Cisco **Nexus 9000v** is also free with a cisco.com account and is a genuine
Cisco NX-OS device — an option if Cisco CLI experience specifically is wanted
for the switch role.

## Consequences

**Gained — and this is not merely consolation.**

- **OPNsense has a REST API.** The responder currently drives containment by
  SSH-ing `shun` at an ASA. An HTTP API is a cleaner, more reliable and more
  testable integration than scraping a CLI — genuinely better engineering for
  the closed loop, and easier to explain.
- **OPNsense ships Suricata IPS integrated**, simplifying the monitoring build and putting
  detection at the perimeter where it belongs.
- **VyOS zone-based firewall** gives the same east-west policy model as IOS ZBF.
- **No licensing expiry** — the lab keeps working after graduation, which
  matters for a portfolio piece people may look at for years.
- **Multi-vendor is a defensible design position**, not an apology: real
  networks are heterogeneous, and building across vendors demonstrates that the
  *architecture* is the transferable skill rather than one vendor's syntax.

**Lost.**

- Cisco CLI practice inside the lab. The switching and routing builds no longer double as CCNA
  revision.
- **Mitigation:** Packet Tracer is free through NetAcad and is purpose-built
  for CCNA practice. Separate the concerns — Packet Tracer for the exam, this
  lab for the project. That separation is cleaner anyway; the lab was always a
  poor fit for drilling exam syntax.

**Unchanged.** Every learning objective, the policy matrix, the containment
thesis, the two-domain enforcement argument and all measurement work survive
intact. The responder's block command was always a configuration string
precisely so the enforcement target could change — that foresight is now paying
off (see [Decision 0001](0001-two-layer-enforcement.md)).

## On unofficial image repositories

Cisco IOSv, IOSvL2 and ASAv images circulate on GitHub and elsewhere.
**These are not used in this project**, for three reasons:

1. **Licensing.** Redistribution is not permitted. This project is public on
   GitHub and presented academically; building it on infringing material is
   indefensible if anyone asks — and someone will.
2. **Provenance.** A security project cannot credibly run on binaries of
   unknown origin. An image modified in transit is precisely the supply-chain
   threat the lab exists to teach about.
3. **Reproducibility.** Objective O5 requires a third party to rebuild the lab
   from the repository. That's impossible if a dependency can't legally be
   named or obtained.

Documenting this reasoning is itself part of the work — a security engineer who
sources components carelessly is a liability regardless of how good the
architecture is.

## Revisit if

CML Personal becomes affordable or is provided by the department. The
architecture is vendor-agnostic by design, so swapping OPNsense for ASAv would
be a configuration change, not a redesign.
