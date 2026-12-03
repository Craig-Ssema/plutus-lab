# Decision 0003 — Living with VirtualBox's nested virtualisation limit

**Status:** accepted, with a trigger for revisiting
**Date:** 2026-09-22
**Supersedes nothing. Constrains:** the whole project.

---

## Context

The lab runs four layers deep:

```
Windows 10          host, Intel i7-7500U, 2 cores / 4 threads, 16 GB
  VirtualBox 7.2.6  GNS3 VM
    QEMU 10.2.1     with KVM
      vEOS 4.32.11M SW1
```

With vEOS running, the entire GNS3 VM dropped into guru meditation between
one and four minutes in, repeatably, taking the lab and the host's
responsiveness with it.

```
VCPU0: Guru Meditation -2701 (VERR_VMM_RING0_ASSERTION)
PGMAllPool-x86.cpp(4438) pgmPoolTracDerefGCPhys
HCPhys=00000001e38b0000 GCPhys=0000000000000000;
  found page has HCPhys=0000000053db7000 iPte=189 fIsNested=true
```

This is an assertion inside VirtualBox's own ring-0 code, in the page pool
that tracks shadow page-table entries for a nested guest. VirtualBox 7.2.6
implements nested VMX but does not expose hardware EPT to the L1 guest, so
KVM inside the GNS3 VM cannot use hardware second-level address translation
and falls back to shadow paging. VirtualBox then has to track those shadow
entries itself, and its accounting goes inconsistent under load.

Things ruled out:

- **Not the image.** vEOS boots fully and runs EOS 4.32.11M correctly.
- **Not large pages.** `largepages` was already `off`.
- **Not the CPU model.** `-cpu host` made it fire *sooner*, which is why the
  node uses an explicit minimal feature list instead.
- **Not memory pressure.** It fired with 4.6 GB free on the host.

## Decision

**Run the GNS3 VM with 1 vCPU, and keep every node that does not need to be
a virtual machine out of QEMU.**

The assertion is a tracking-consistency failure, and a single vCPU removes
the concurrency that makes it reachable. Verified across a full vEOS boot, a
ZTP-triggered reload, a second boot, the complete the layer 2 build configuration and
the connectivity tests, with no recurrence.

Two supporting rules follow from it:

1. **VPCS and Docker before QEMU.** VPCS runs as a native process on the
   GNS3 VM and Docker containers share its kernel. Neither touches nested
   virtualisation. The the layer 2 build test hosts are VPCS for exactly this reason,
   and later hosts should be Docker unless they genuinely need a kernel of
   their own.
2. **GNS3 must not reset the VM.** `gns3_controller.ini` had
   `allocate_vcpus_ram: true` with `vcpus: 2`, so launching the GNS3 GUI
   would have silently restored the crashing configuration. Set to
   `allocate_vcpus_ram: false`, `vcpus: 1`, `ram: 6144`, and `when_exit`
   changed from `stop` to `keep` so closing the GUI no longer tears down a
   running lab.

## Consequences

**Accepted cost.** One core for the whole GNS3 VM. vEOS takes roughly four
minutes to reach a login prompt rather than two, and the console is sluggish
during EOS agent startup. For configuration work this is an irritation, not
a blocker.

**Unresolved.** Whether one core carries the seven-node topology. SW1 is the
only QEMU node so far. R1 (VyOS) and the OPNsense firewall are both VMs and
both must run at once from the routing build onward, and timing-sensitive MTTC
measurement on a single oversubscribed core is a genuine threat to the
headline metric's credibility.

**Trigger for revisiting.** If the routing build cannot hold SW1, R1 and OPNsense up
together for ten minutes, or if MTTC variance across runs exceeds the
measurement itself, move the GNS3 VM to **VMware Workstation Player**.

VMware exposes hardware EPT to the guest, so KVM inside uses hardware
second-level address translation and never reaches VirtualBox's shadow-paging
path. It is the configuration GNS3 documents as preferred, and it is free for
personal use. Estimated cost of the move is about an hour: install Player,
import the GNS3 VM appliance, re-upload the two Arista images, recreate the
nodes. The images, project files and all the build scripts live on `D:` and
survive the move untouched.

The reason for not moving now is that the single-vCPU configuration works and
the layer 2 build is verified on it. Moving platforms mid-project on a hypothesis would
have traded a known-good state for an unknown one.

## For the report

This belongs in the write-up rather than being buried. The interesting part
is not that a bug was hit, it is that the diagnosis was available: the VM log
named the source file, the line number, and the fact that the failing page
was a nested one. That turned "GNS3 keeps crashing" into a specific,
bounded, workaroundable defect in a named component — and the workaround was
chosen to match the mechanism rather than by trying settings at random.

It is also a real lesson about lab architecture. Four layers of
virtualisation on consumer hardware is not free, and the correct response to
a hypervisor limit is usually to need less of it, not to fight it. Every node
demoted from a full VM to a container or a simulated host buys back
reliability.

---

# VERDICT — 2026-09-22. The trigger fired.

This decision named its own trigger: *"If the routing build cannot hold SW1, R1 and
OPNsense up together for ten minutes, move the GNS3 VM to VMware Workstation
Player."*

**It could not.** FW1 was added as the third QEMU node and VirtualBox
guru-meditated again — a second crash, with a **different** error from the
first:

```
VCPU0: Guru Meditation -4014 (VERR_VMX_INVALID_GUEST_STATE)
```

The first crash was `VERR_VMM_RING0_ASSERTION` in the shadow page-table pool
(`pgmPoolTracDerefGCPhys`). This one is the L1 guest's VMX state going
invalid outright. Two different nested-VMX failure modes from the same host,
which is the point: this is not one bug with one workaround, it is the
nested-virtualisation implementation not being sound enough to carry the
load.

## The evidence, laid out

| Configuration | QEMU/KVM nodes | Result |
|---|---|---|
| SW1 alone | 1 | crashed in 1–4 min at 2 vCPU; **stable at 1 vCPU** |
| SW1 + R1 | 2 | **stable 2h20m**, no guru |
| SW1 + R1 + FW1 | 3 | **guru meditation**, `VERR_VMX_INVALID_GUEST_STATE` |

Total VM uptime at the crash was 3h25m, of which roughly the last 50 minutes
had three nodes running.

**Memory was never the constraint.** At three nodes the GNS3 VM reported
**29–32% memory used** — about 1.8–2.0 GB of 6144 MB. Host had ~2.6 GB free.
The single vCPU, by contrast, sat pinned at **100%** from the moment the
third node started.

So the honest summary is: one core, three KVM guests, and a hypervisor whose
nested-VMX support gives out under that. Reducing RAM would not have helped.
Adding RAM will not help.

## Decision

**Move the GNS3 VM to VMware Workstation Player.** The reasoning in this
ADR's original "trigger for revisiting" section stands: VMware exposes
hardware EPT to the guest, so KVM inside uses hardware second-level address
translation and never touches the shadow-paging path VirtualBox mishandles.
It is the configuration GNS3 documents as preferred, and it is free for
personal use.

Cost is about an hour: install Player, import the GNS3 VM appliance,
re-upload the four images, recreate the nodes. Everything that matters —
images, project export, build scripts, all configs — lives on `D:` and
survives untouched. The project is already exported to
`D:\plutus-lab-vms\plutus-lab.gns3project`.

**Also give it more than one vCPU.** The host is a 2-core / 4-thread
i7-7500U. Two vCPUs on VMware is the configuration to try; the single-vCPU
restriction was a workaround for a VirtualBox bug, not a resource decision,
and it should not be carried over without testing.

## Interim state

The lab is left running the two-node configuration that is known stable:
SW1 and R1 up, FW1 stopped. The routing build's routing half is verified and does not
depend on FW1.

## Why this belongs in the report

The original decision — stay on VirtualBox, take the single-vCPU workaround,
and write down the condition that would change the answer — was correct even
though the answer changed. The layer 2 build got verified on a known-good platform
instead of being blocked behind a speculative migration, and when the
migration became necessary there was a pre-agreed test rather than an
argument.

That is the useful shape: **decide with the information you have, write down
what would change your mind, and then actually check.** The trigger was
written before FW1 existed and it fired on the first attempt — which is
worth more in a report than a platform choice that happened to be right.

---

## Outcome — confirmed 2026-09-23

The move was carried out and the decision is validated.

**VMware Workstation 26.0.1 build-25688693**, GNS3 VM 2.2.61 imported with
`ovftool` and SHA256-verified, `numvcpus = "2"`, `memsize = "6144"`,
`vhv.enable = "true"`.

| Configuration | QEMU/KVM nodes | VirtualBox | VMware |
|---|---|---|---|
| SW1 alone | 1 | crashed at 2 vCPU; stable at 1 | stable |
| SW1 + R1 | 2 | stable 2h20m | stable |
| SW1 + R1 + FW1 | 3 | **guru meditation** | **stable** |
| + three VPCS hosts | 6 | not attempted | **stable**, 23.7% CPU idle |

All three network appliances were then configured and verified in one
sitting, which was never possible on VirtualBox.

### Cost of the move, recorded honestly

Four hours, most of it not the hypervisor itself:

- The VMware silent install (`/s /v"/qn ..."`) fails on Windows 26H1 — the
  bootstrapper logs OS info and exits. The GUI installer worked.
- `ovftool` was given a destination with a trailing backslash, which
  escaped the closing quote and produced `...vmware"\GNS3 VM\`.
- `vmrun start` returned "Unknown error" because **VMAuthdService** was
  stopped despite being set to Automatic.
- GNS3 looks for `vmrun.exe` under `Program Files (x86)`; VMware 26H1
  installs to `Program Files`. Fixed with a `[VMware]` section in
  `gns3_server.ini`.
- GNS3's VMware engine only finds a VM that is in VMware's library
  (`inventory.vmls`), which means opening it once in the GUI.

None of these are reasons to reverse the decision. They are the kind of
friction that belongs in a report's limitations section rather than being
quietly dropped.
