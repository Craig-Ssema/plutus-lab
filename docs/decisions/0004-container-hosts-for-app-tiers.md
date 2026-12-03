# Decision 0004 — Containers, not VMs, for the three application tiers

**Status:** accepted, 2026-09-23
**Supersedes nothing. Depends on** [Decision 0003](0003-virtualisation-platform.md)

## Context

The application build needs web-01, api-01 and db-01 to run real software — nginx, Node
and Postgres. Today they are VPCS nodes, which are toy IP stacks that can
ping and nothing else.

The memory budget decides this, and it is not close:

| | Figure |
|---|---|
| Windows host RAM | 15.9 GB total, **2.5 GB free** |
| Host logical CPUs | 4 |
| GNS3 VM allocation | 6144 MB (raised from VirtualBox's 1 vCPU by Decision 0003) |
| GNS3 VM in use with the six current nodes | 4379 MB used, **1541 MB available** |
| A minimal Debian VM | 512–1024 MB **each** |
| The three containers | ~250 MB combined at rest |

Three more QEMU VMs need 1.5–3 GB the VM does not have, and the host cannot
give it — 2.5 GB free with four logical CPUs already carrying SW1, R1 and
FW1. Raising the GNS3 VM's allocation means starving Windows.

Decision 0003 already established that **CPU, not memory, was the VirtualBox
constraint**. On VMware memory becomes the binding one, and this is where it
binds.

## Decision

**Run web-01, api-01 and db-01 as GNS3 Docker nodes** on the `vm` compute,
which reports `docker` among its supported node types. Images pulled and
verified present:

```
nginx:1.29-alpine      93.5 MB
node:22-alpine          238 MB
postgres:17-alpine      424 MB
```

kali-01 stays VPCS until the monitoring build needs it to actually run tools.

Egress from the GNS3 VM was confirmed before committing to this: the
registry answers `HTTP 401` unauthenticated, which is the correct response
and proves DNS, routing and TLS all work through the VM's NAT adapter.

## What this costs — scored, not hand-waved

The honest question is how much attack realism a container gives up against
a VM. The answer depends entirely on which attack, and the loss is
concentrated in exactly one row:

| Attack class | Fidelity | Reasoning |
|---|---|---|
| Network recon, lateral movement, VLAN probing | **~100** | A GNS3 Docker node gets a real veth on a real link. Real Ethernet frames, real 802.1Q tags through SW1, really routed by R1, really visible to Suricata on the wire. Nothing is simulated. |
| Application attacks — JWT tampering, IDOR, credential stuffing, API key abuse, rate-limit evasion | **~100** | These execute against the Node process. The kernel underneath is irrelevant to them. |
| Containment enforcement and **MTTC** | **~100** | The responder writes an OPNsense alias and kills an application session. Both are identical either way. **The headline metric is untouched.** |
| Host compromise — local privilege escalation, kernel exploit, systemd or cron persistence, rootkit | **~35** | The entire loss lives here. A container has no init, no own kernel, no real service manager. Root in the container is not ownership of the host. |
| Host telemetry — auditd, journald, file integrity | **~50** | Runnable in a privileged container, but events come from the shared kernel and are noisy. |

**Weighted by what this project actually measures — network detection,
application abuse, and time to contain — roughly 85/100.** A red-team
playbook leaning hard on host privilege escalation would score nearer 65.

## Consequences

**Good:**

- Fits the 1541 MB headroom with room left over
- Boots in seconds rather than minutes, so the attack/detect/contain loop
  can be re-run many times while tuning MTTC
- No SW1 reconfiguration: VLAN membership and port-security are per-port,
  and each container presents exactly one MAC, which is what
  `switchport port-security mac-address maximum 1` already expects

**Bad, and accepted:**

- Host-level attacks are not credible against these nodes
- Shared kernel means container escape is not VM escape, and the report must
  not claim otherwise

**The escape hatch, which costs nothing now:** promoting a single node to a
real VM later is a per-port swap. SW1's Et5 does not care whether a
container or a VM is behind it — the VLAN assignment, the port-security
limit and the verification evidence all stand unchanged. If the monitoring build needs a
believable host-level target, db-01 gets promoted alone and the other two
stay containers.

## Alternatives rejected

- **Three full Linux VMs.** Correct on realism, impossible on memory. Would
  mean shutting SW1 or FW1 down to test anything — exactly the two-node
  squeeze that made the routing build painful and produced Decision 0003.
- **Raise the GNS3 VM allocation.** 2.5 GB free on the host. Taking it makes
  Windows swap, which slows every measurement the project depends on.
- **Run the app tiers outside GNS3 on the Windows host.** Cheapest of all,
  and fatal: the traffic would never cross SW1 or R1, so Suricata would
  never see it and the segmentation being defended would not exist.

---

## Outcome — measured the same day

Built and verified 2026-09-23. The memory argument was not close; it was
not even the same order of magnitude.

| Container | Resident memory |
|---|---|
| db-01 — postgres:17-alpine, database actually running | 23.94 MiB |
| web-01 — nginx:1.29-alpine, serving | 4.38 MiB |
| api-01 — node:22-alpine, shell | 1.57 MiB |
| **Total** | **~30 MiB** |

Against 1.5–3 GB for three Linux VMs. GNS3 VM memory available went from
1541 MB with the three VPCS placeholders to **1441 MB with three real
service containers** — a net cost of about 100 MB to gain a database, a web
server and a runtime. Seven nodes now run together at 15.4% CPU.

**The port-security claim held exactly.** SW1 needed no change at all:

```
Secure Port  MaxSecureAddr  CurrentAddr  SecurityViolation  Security Action
 Et2                     1            1                  0          Shutdown
 Et4                     1            1                  0          Shutdown
 Et5                     1            1                  0          Shutdown

Et2  web-01  connected  10     Et4  api-01  connected  20
Et5  db-01   connected  30
```

One MAC per port, zero violations, correct VLAN on each — the containers
dropped into ports configured in the layer 2 build for VPCS nodes and the switch did
not notice the difference. That is the same property the escape hatch above
depends on.

Routing verified from web-01: gateway and same-VLAN peer at **ttl 64**,
api-01 and db-01 at **ttl 63**. Postgres 17.11 accepting connections, nginx
serving.

### Two implementation traps, both silent

1. **GNS3 writes its sample `/etc/network/interfaces` when it first
   initialises a node's directory, which happens at *start*, not at create.**
   Writing the config before the node has ever started returns HTTP 200 and
   is then overwritten. The node must be started once, then configured, then
   restarted.
2. **busybox ifupdown — every alpine image — rejects CIDR in the `address`
   line.** It needs `address` and `netmask` separately. With CIDR the
   interface comes up with no address at all, which is indistinguishable
   from the file never being read.

Both were caught by reading the file back through the API instead of
trusting the write's status code — the same discipline that caught the
would-be corrupt image upload in the routing build.
