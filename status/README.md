# asentum-status

Records the health of the network and every public Asentum service once a
minute, keeps the history, and serves it to explorer.asentum.com/status. The
page shows real 90-day uptime and an incident log, not only what the browser
saw while it was open.

Runs on the gateway next to the indexer: `asentum-status.service`, server
addresses in `/etc/asentum-status.env` (see `asentum-status.env.example`),
`node src/index.mjs`, data in `data/status.db`, API on 127.0.0.1:3003.
The explorer reaches it through `pages/api/status/[...path].js` (GET only).

## What it checks (src/checks.mjs)

| Component | Group | ok | degraded | down |
|---|---|---|---|---|
| Block production | Network | new block within 30 s | 30 s to 5 min | over 5 min |
| Finality | Network | under 20 behind | 20 to 60 | over 60 |
| Foundation validators | Network | 4 of 4 voting | 3 of 4 | 2 or fewer |
| Community validators | Network | % of community stake prevoting on time (goal 66.7%) | nobody | |
| Public RPC | Access | eth_blockNumber answers | over 2 s | error |
| RPC nodes | Access | 6 of 6 within 50 blocks | 2 to 5 | under 2 |
| Explorer index | Access | under 100 behind | 100 to 600 | over 600 or no answer |
| Faucet | Access | stats say ok | not ok | no answer |
| Node snapshot | Access | under 6 h old | 6 to 24 h | over 24 h |
| asentum.com, Explorer, Auras, Airdrop, IDE, Developer Console, Support | Apps | loads | over 4 s | 404, 5xx, no answer |

Thresholds match the health bot. Public on purpose: no box names, IPs or
disks. Disks and per-box detail stay in the bot.

## History (src/store.mjs)

- `samples`: every check, kept 14 days (24 h bars, charts)
- `daily`: seconds ok / degraded / down per component per UTC day, kept forever
  (90-day bars, uptime %). Degraded counts as up. Time while the collector
  was off is not counted either way (gaps capped at 5 min).
- `incidents`: opened after 3 bad checks in a row (backdated to the first),
  worst state kept, closed after 3 good checks. `note` is for a human line.

## API (src/server.mjs)

`/summary`, `/daily?component=&days=`, `/hourly?component=&hours=`,
`/samples?component=&hours=`, `/incidents?component=&limit=`

## Plan

1. **Collector live** (this folder): deploy the service, let it gather
   history. Nothing public changes yet.
2. **Status page reads it**: overall banner, groups, 90-day bars with
   uptime % per component, a 24 h view, incident history, block time and
   finality charts from `/samples`. Keep the live in-browser block ticker on
   top.
3. **One source of truth**: the health bot reads `/summary` instead of
   probing on its own, and pages on incident open/close. Its private checks
   (disks, per-box) stay in the bot.
4. **Incident notes**: an owner-only bot button to add a public note to an
   open incident ("investigating", "fixed in 0.9.8").
5. **Later**: Operator update feed, @AsentumBot and the support bot, Auras
   RPC, the native names service; an RSS/JSON feed of incidents.
