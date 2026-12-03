# Plutus

Plutus is a paper-trading platform (crypto and stocks, competitions, a social hub, direct messages) built
together with a segmented network that detects and contains attacks on it.

The project has three parts:

- **The app**: React front end, Node/Express API and PostgreSQL. The server owns every price and balance, so
  the browser can ask to trade but can't set a price or a balance.
- **The network**: a GNS3 lab with four zones (DMZ, APP, DATA, MGMT), a VyOS router with a zone firewall,
  an Arista switch and an OPNsense edge firewall.
- **Monitoring and response**: Suricata on a mirror port, a correlator that turns network and app events into
  incidents, and a responder that blocks addresses or locks accounts, then checks the block really holds.

![Lab topology](docs/images/topology.png)

The same lab running in GNS3 (all nodes up; ext-01 is the outside test host, mgmt-bridge is the management path):

![GNS3 lab](docs/images/gns3-lab.jpg)

## Run the website on its own

You don't need the lab to try the app. With Docker installed:

```sh
cp .env.example .env        # then set your own passwords in .env
docker compose up --build
```

Open http://localhost:8080 and sign in as `alice@plutus.invalid` (or `admin@plutus.invalid` for the admin
pages) with the `SEED_USER_PASSWORD` you chose. The first start builds the images, creates the database and
loads 90 days of demo data, so give it a few minutes.

In this mode crypto prices are live (the API fetches them from CoinGecko/Kraken every 90 s). Stock prices,
news and chart candles come from the lab's price feed, so they show the seeded values. The monitoring
features (SOC page, automatic response) need the lab.

To start again from an empty database: `docker compose down -v`.

## Run the full lab

The lab runs on a Windows host with VMware Workstation and GNS3 2.2 (the GNS3 VM hosts all nodes).

1. Copy `scripts/lab-secrets.example.ps1` to `scripts/lab-secrets.local.ps1` (and the `.bat` one the same way)
   and fill in your own values. `*.local.*` files are ignored by git.
2. Copy `scripts/vm/restart-api.example.sh` to `restart-api.local.sh` and fill it in.
3. Start everything:
   ```
   powershell -ExecutionPolicy Bypass -File scripts\start-lab.ps1
   ```
   This starts the GNS3 VM and server, checks Docker, re-registers the nodes, starts the API and the price
   feed, and opens the site.
4. Open the site with `scripts\open-app-tunnel.bat` (and the SOC page with `open-soc-tunnel.bat`).
5. Shut down with `scripts\stop-lab.ps1` before turning the computer off.

Other useful scripts: `deploy-api.ps1`, `deploy-web.ps1`, `deploy-monitoring.ps1`, `lab-status.ps1`,
`reset-password.ps1`. Scripts in `scripts/vm/` run on the GNS3 VM and are pushed there by the Windows scripts.

### Zones

| Zone | VLAN | Subnet | Hosts |
|---|---|---|---|
| DMZ | 10 | 10.20.10.0/24 | web-01 (nginx), kali-01 (test attacker) |
| APP | 20 | 10.20.20.0/24 | api-01 (Node API) |
| DATA | 30 | 10.20.30.0/24 | db-01 (PostgreSQL) |
| MGMT | 40 | 10.20.40.0/24 | mon-01 (Suricata, correlator, responder) |

Every zone pair has its own default-drop rule set on R1 (`network/router/`). FW1 only lets HTTPS in to web-01.
The app servers have no internet access; prices come in through a feed on the GNS3 VM.

## Detection rules

| Rule | What it catches | Source | Response |
|---|---|---|---|
| R1 | DMZ to DATA attempt followed by a DB auth failure | network + DB | block address on R1 |
| R2 | Port scan | network | block address on R1 |
| R3 | Direct connection to Postgres from outside the APP zone | network | block address on R1 |
| R4 | Credential stuffing (many accounts from one address) | app | sign-in block for that address |
| R5 | Dormant account suddenly active | app | sign the user out |
| R6 | One user requesting another user's data | app | sign the user out |
| R7 | Wash trading between two accounts | app | suspend both entries (after approval) |
| R8 | A server opening a connection to the outside | network | alert |
| R9 | Sign-in from a new place | app | lock account, revoke keys (after approval) |

Results from the attack runs are in [docs/results/time-to-contain.md](docs/results/time-to-contain.md) and the
incident write-ups in [docs/incident-reports](docs/incident-reports).

## Screenshots

| | |
|---|---|
| ![Markets](docs/images/screenshots/markets.png) | ![Trade](docs/images/screenshots/trade.png) |
| Markets: live crypto and stock prices | Trading: the server sets the price and fee |
| ![Portfolio](docs/images/screenshots/portfolio.png) | ![Compete](docs/images/screenshots/compete.png) |
| Portfolio and equity curve | Competitions and duels |
| ![Hub](docs/images/screenshots/hub.png) | ![FW1 rules](docs/images/screenshots/fw1-wan-rules.jpg) |
| Hub: posts with verified trades, news, messages | FW1: the only inbound rule is HTTPS to web-01 |
| ![Port scan contained](docs/images/screenshots/soc-port-scan.png) | ![Stolen credentials contained](docs/images/screenshots/soc-stolen-credentials.png) |
| SOC page: a port scan from kali-01 blocked at R1 | SOC page: a sign-in with a stolen password, locked after approval |
## Project layout

```
app/
  api/          Node/Express API (auth, trading, competitions, hub, messages, security events)
  web/          React + Vite front end, nginx configs
  db/
    migrations/ schema, applied in order
    seed/       demo data generator and frozen price history
monitoring/     correlator, responder, Suricata rules, tests
network/        router (VyOS), switch (Arista) and firewall (OPNsense) configuration
scripts/        Windows scripts to start, stop and deploy the lab
  vm/           scripts that run on the GNS3 VM
demo/           shortcuts used for the live demo
docs/           design decisions, results, incident reports
```

## Tests

```sh
cd app/api && npm test                           # metrics and prize maths
python3 monitoring/tests/test_correlator.py      # every rule, positive and negative case
python3 monitoring/tests/test_responder.py
MON_DATA=/tmp/rt python3 monitoring/tests/test_console_commands.py
```

## Notes

- All users, trades and messages in the demo data are invented. Email addresses use the `.invalid` domain.
- Trading uses play money and play credits only; nothing can be bought or withdrawn.
