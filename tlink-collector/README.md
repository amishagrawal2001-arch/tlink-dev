# tlink-collector

**Metrics client for tlink.**

Scrape Prometheus-format `/metrics` endpoints, poll SNMP v2c agents, or take metrics that Telegraf pushes as InfluxDB line protocol. Scrape — Prometheus server itself, Telegraf's `prometheus_client` output, Node Exporter, Blackbox Exporter, your app's `/metrics` route, anything speaking the [Prometheus text-exposition format](https://prometheus.io/docs/instrumenting/exposition_formats/). View live gauges, counters, rates, and current state alongside your SSH / RDP / gNMI tabs. Ships with a Mock source for demos and offline development.

## Quickstart

**From the Tools menu** (bottom-left shortcut bar → wrench icon):

- **Mock metrics source** — no setup; a synthetic exporter with 5 hosts × 4 metrics starts streaming immediately.
- **Prometheus** — defaults to `http://localhost:9090/metrics` (Prometheus server's own self-scrape).
- **Telegraf endpoint** — defaults to `http://localhost:9273/metrics` (Telegraf's `prometheus_client` output default port).
- **InfluxDB line protocol (Telegraf push)** — listens on `http://127.0.0.1:8186` for writes; point Telegraf's `outputs.influxdb` at it.
- **SNMP v2c agent** — fill in the agent's address and community; walks `system`, `ifTable` and `ifXTable` every 30 s.

Each entry opens the profile edit modal pre-filled with the right template; fill in URL / auth / scrape interval and hit **Save** to open the session tab.

**From Settings → Profiles**: **+ New profile** → **Collector target** → pick source → fill fields → **Connect**.

## View modes

Switch above the values: **Wire** · **Latest** · **Graphical**. The filter applies to all three.

- **Wire** (default) — every value as it arrives: time, path, value. Pause, filter, and export as JSONL or CSV.
- **Latest** — one row per series with its value, a small chart, the change (a rate for counters) and its age. Series that share labels (an interface, a CPU, a host) are one group. A star keeps a series at the top.
- **Graphical** — one chart per label combination of the chosen metric. Counters are drawn as rates in Auto mode: bytes as B/s (interface octets as bit/s), packets as packets per second.

**Click a chart** to enlarge it, and move the pointer over it to read a value and its time.

## Data sources

### Mock

Zero config — picks a scenario and fans out across N synthetic hosts, emits four metrics each (`cpu_percent`, `memory_bytes`, `requests_total`, `errors_total`) on your chosen scrape interval. Scenarios shape how values move:

| Scenario | What it looks like |
|---|---|
| `idle` | Low CPU (5-30 %), gentle memory jitter, small counter growth. Good for calm-dashboard testing. |
| `busy` | High CPU (60-95 %), climbing memory, steady request counter growth, occasional errors. |
| `flapping` | CPU spikes to 90+ % every 6 ticks then recovers. Exercises rate detection + alerting UIs. |
| `growing` | Deliberate memory leak (+1 MiB/tick), high request rate, slow error accrual. |

Raise the host count to try the views with many series.

### Prometheus / Telegraf

Point `url` at any Prometheus-text-format endpoint. The adapter:

- Scrapes on the profile's `scrapeIntervalSec` cadence (first scrape at +50 ms so the UI has data on first render).
- Parses the full text-exposition spec — labels with escaped `\"`, `\\`, `\n` sequences; scientific notation; optional per-sample timestamp (ms since epoch); `+Inf` / `-Inf` / `NaN`.
- Encodes each series as `/prometheus/<name>[k1=v1][k2=v2]…` with sorted-key labels for stable paths across scrapes.
- Keeps parsing on a bad line — a malformed metric doesn't drop the whole scrape.
- A failure (HTTP 500, a cut-off answer, 15 s without an end, a page without metrics) is said once above the values; the next read is tried on time, and the line goes away when one works.

Auth: a **bearer token** is used instead of **username/password** when both are set. A login typed into the URL (`http://user:password@host/…`) moves to its own fields. `insecureTls` flips `rejectUnauthorized: false` on HTTPS requests for self-signed lab certs.

**Metric filter** is a regex invalid regex falls back to escaped-substring match rather than silently dropping everything. Example: `^(node_cpu|node_memory)` scopes to just those families.

### InfluxDB line protocol (Telegraf push)

The other way round: the collector listens, and Telegraf (or anything that writes to InfluxDB) pushes. Add to `telegraf.conf`:

```toml
[[outputs.influxdb]]
  urls = ["http://127.0.0.1:8186"]
  skip_database_creation = true
```

The profile's InfluxDB tab shows this snippet for its own address. The listener:

- Takes `POST /write` (InfluxDB v1, Telegraf `outputs.influxdb`) and `POST /api/v2/write` (v2, `outputs.influxdb_v2`), with the `precision` parameter and gzip bodies (up to 32 MB unpacked). Answers `/ping`, `/health` and `/query` (so Telegraf's create-database call succeeds) without storing anything.
- Turns each field into a sample at `/influx/<measurement>[tag=value]…/<field>`, tags sorted, so `cpu,cpu=cpu0,host=mac usage_idle=97` becomes `/influx/cpu[cpu=cpu0][host=mac]/usage_idle`. Floats, integers (`12i`, `12u`), strings and booleans are read; lines without a timestamp get the time they arrived.
- Skips malformed lines (said above the values) and keeps the rest; a write with only bad lines gets a 400.
- Listens on **127.0.0.1** by default, so only this computer can write. Set the address to `0.0.0.0` to take writes from your network, and set a **token** then: writers send it as `Authorization: Token …` (v2 `token`), as the basic-auth password (v1 `password`), or as `?p=…`.
- Runs while a tab or a dashboard uses the profile, and closes the port after that. If the port is taken, the tab says so and tries again every 10 s.

**Metric filter** matches the measurement or `measurement_field` (e.g. `^(cpu|mem)` or `cpu_usage_idle`).

### SNMP v2c

Polls an agent (a switch, router, server running net-snmp, …) over UDP on the profile's interval. Built in, no extra tools.

- **What to walk** — one per line: a numeric OID (`1.3.6.1.4.1.2021.11`) or a name: `system`, `interfaces`, `ifTable`, `ifXTable`, `hrStorageTable`, `hrProcessorLoad`, `ucdMemory`, `laLoad`, `ucdCpu`. Empty walks `system`, `ifTable` and `ifXTable`.
- **Paths** use MIB names where known: `ifHCInOctets.3` → `/snmp/ifHCInOctets[ifIndex=3]`, `sysUpTime.0` → `/snmp/sysUpTime`. Anything else keeps its numbers: `/snmp/1.3.6.1.4.1.9.9.109.1.1.1.1.8[index=7]`. There is no MIB loader.
- **Values**: numbers stay numbers (Counter64 included); printable strings are text; binary strings (MAC addresses) are colon-separated hex.
- **Rates**: values the agent sends as Counter32 or Counter64 are drawn as rates in Auto mode.
- **Walks** use GetBulk (max-repetitions 25, halved when the agent says `tooBig`), stop at the end of the subtree, and give up on an agent that goes backwards or past 20,000 values in one subtree. A root that is a single instance (`sysUpTime.0`) is fetched with a Get.
- **No answer** (wrong address, port or **community** — v2c agents ignore a wrong community silently): each request waits the timeout (3 s) and retries once, then the tab says so and the rest of that poll is skipped.
- **Metric filter** matches the name after `/snmp/` (e.g. `^(ifHC|sysUpTime)`).
- v2c only: no v1 (no GetBulk) and no v3 (needs USM authentication and privacy).

## Troubleshooting

**No URL, or one that can't be read** — the tab says so. `host:port/path` without `http://` works.

**"HTTP 404 Not Found"** — endpoint responded but the path isn't `/metrics`. Check the exporter's docs; some use `/metrics/`, `/-/metrics`, or a custom route.

**No end after 15 s** — the exporter is slow, or its page is very large. The metric filter doesn't help here; it applies after the read.

**TLS handshake refused on HTTPS** — turn on **Insecure TLS** for self-signed labs.

**A counter's chart starts empty** — a rate needs two reads.

## Configuration reference

Per-profile options (Settings → Profiles → your Collector target):

| Field | Notes |
|---|---|
| Source | `mock`, `prometheus`, `influx` or `snmp`. Telegraf works with `prometheus` (its `prometheus_client` output URL) or `influx` (its `outputs.influxdb` pushes here). |
| Scrape interval | Seconds. Default 10 (5 for Mock). Minimum 1. Not used by `influx` (push). |
| URL | Required for `prometheus`. Must be `http://` or `https://`. |
| Username / Password | Basic auth. The password is stored encrypted, with its key in the keychain. |
| Bearer token | Takes precedence over basic auth when both set. |
| Insecure TLS | Skip server cert verification. HTTPS only; `http://` ignores this field. |
| Metric filter | Optional regex applied to metric names after scraping (for `influx`: the measurement or `measurement_field`). Invalid regex falls back to substring. |
| Listen address / Port | `influx` only. Default `127.0.0.1` / `8186`. `0.0.0.0` takes writes from your network. |
| Token | `influx` only. Optional; when set, writes without it get a 401. |
| Agent address / Port | `snmp` only. Port default `161`. |
| Community | `snmp` only. Default `public`. |
| What to walk | `snmp` only. Subtree names or OIDs, one per line. |
| Max repetitions / Timeout | `snmp` only. Defaults 25 and 3000 ms (one retry). |
| On-disk history | Days to keep the values, 0 (default) for none. Shown again when the tab opens. |
| Mock host count | Mock only. Default 5; raise it to try many series. |
| Mock scenario | Mock only. `idle` · `busy` · `flapping` · `growing`. |

## Under the hood

- A source implements `start(profile) → CollectorHandle`, which emits `sample`, `error` and `good`. The broker runs one per profile, shared by its tabs and dashboards, and starts it again when the profile is edited.
- Paths follow gNMI's list-key syntax (`/prometheus/<name>[k1=v1][k2=v2]…`), so the views, rates, units and charts in `tlink-core/src/telemetry` are the same for both plugins.
- Whether a series is a counter comes from the source (`# TYPE`, SNMP's Counter types); without that, from its name (`*_total`, `*-octets`, `bytes_recv`, …).

## Not yet supported

- **Protobuf exposition format** — rarely used by exporters today; text format covers ~100 % of what you'll hit.
- **OpenMetrics-specific features** (exemplars, suffix stripping conventions) — parsed as plain text; no semantic handling yet.
- **Pushgateway**, **ServiceMonitor-style discovery**, or **relabeling** — bring the final URL yourself.
- **OTLP** — a separate source type; not on the roadmap.
- **InfluxDB queries** (Flux / InfluxQL against a running InfluxDB) — the `influx` source only receives writes.

## Source

- Plugin: [`tlink-collector/src`](./src)
- Prometheus adapter + parser: [`src/services/prometheus.service.ts`](./src/services/prometheus.service.ts)
- Mock source: [`src/services/mock.service.ts`](./src/services/mock.service.ts)
- InfluxDB listener + line-protocol parser: [`src/services/influxLineProtocol.ts`](./src/services/influxLineProtocol.ts)
- SNMP: BER codec [`src/services/snmpBer.ts`](./src/services/snmpBer.ts), session + walk + poller [`src/services/snmpClient.ts`](./src/services/snmpClient.ts), OID names [`src/services/snmpNames.ts`](./src/services/snmpNames.ts)
- Views, rates, units and charts: [`tlink-core/src/telemetry`](../tlink-core/src/telemetry)
