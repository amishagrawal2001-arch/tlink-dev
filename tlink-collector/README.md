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

Toggle in the center-pane toolbar: **Wire log** · **Latest** · **Graphical**.

- **Wire log** (default) — every scraped sample as a row: timestamp, path, value, kind. Filter, pause, or copy as JSONL.
- **Latest** — one row per unique path with the current value, a sparkline of the last N samples, delta from previous, and age. Grouped by metric name + list key, so `node_cpu_seconds_total` with 8 CPUs renders as a single group with 8 rows.
- **Graphical** — chart-card grid. One card per label combination sharing a common metric name. Windowable (1m / 5m / 15m / 30m / 1h / All), auto-scales byte counters (GiB / MiB / K B/s), rate mode auto-detects `_total` / `-octets` / `-pkts` counters and plots per-second delta instead of the raw monotonic value.

**Click a chart card** to expand into a full-pane view with x/y axis labels, hover crosshair, and exact-value tooltip.

## Data sources

### Mock

Zero config — picks a scenario and fans out across N synthetic hosts, emits four metrics each (`cpu_percent`, `memory_bytes`, `requests_total`, `errors_total`) on your chosen scrape interval. Scenarios shape how values move:

| Scenario | What it looks like |
|---|---|
| `idle` | Low CPU (5-30 %), gentle memory jitter, small counter growth. Good for calm-dashboard testing. |
| `busy` | High CPU (60-95 %), climbing memory, steady request counter growth, occasional errors. |
| `flapping` | CPU spikes to 90+ % every 6 ticks then recovers. Exercises rate detection + alerting UIs. |
| `growing` | Deliberate memory leak (+1 MiB/tick), high request rate, slow error accrual. |

Host count is configurable 1-N — set to 50+ to pressure-test the throttled change-detection path.

### Prometheus / Telegraf

Point `url` at any Prometheus-text-format endpoint. The adapter:

- Scrapes on the profile's `scrapeIntervalSec` cadence (first scrape at +50 ms so the UI has data on first render).
- Parses the full text-exposition spec — labels with escaped `\"`, `\\`, `\n` sequences; scientific notation; optional per-sample timestamp (ms since epoch); `+Inf` / `-Inf` / `NaN`.
- Encodes each series as `/prometheus/<name>[k1=v1][k2=v2]…` with sorted-key labels for stable paths across scrapes.
- Keeps parsing on a bad line — a malformed metric doesn't drop the whole scrape.
- Transient failures (HTTP 500, dropped socket, 15 s timeout) emit on the tab's error strip but keep the timer running — a flapping endpoint shouldn't force a reconnect.

Auth: **Bearer token** wins over **basic (username/password)** when both are set, matching how most exporters document their options. `insecureTls` flips `rejectUnauthorized: false` on HTTPS requests for self-signed lab certs.

**Metric filter** is a regex compiled once per start; invalid regex falls back to escaped-substring match rather than silently dropping everything. Example: `^(node_cpu|node_memory)` scopes to just those families.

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
- Skips malformed lines (reported on the tab's error strip) and keeps the rest; a write with only bad lines gets a 400.
- Listens on **127.0.0.1** by default, so only this computer can write. Set the address to `0.0.0.0` to take writes from your network, and set a **token** then: writers send it as `Authorization: Token …` (v2 `token`), as the basic-auth password (v1 `password`), or as `?p=…`.
- Starts when the session tab opens and closes the port when it closes. If the port is taken, the error strip says so.

**Metric filter** matches the measurement or `measurement_field` (e.g. `^(cpu|mem)` or `cpu_usage_idle`).

### SNMP v2c

Polls an agent (a switch, router, server running net-snmp, …) over UDP on the profile's interval. Built in, no extra tools.

- **What to walk** — one per line: a numeric OID (`1.3.6.1.4.1.2021.11`) or a name: `system`, `interfaces`, `ifTable`, `ifXTable`, `hrStorageTable`, `hrProcessorLoad`, `ucdMemory`, `laLoad`, `ucdCpu`. Empty walks `system`, `ifTable` and `ifXTable`.
- **Paths** use MIB names where known: `ifHCInOctets.3` → `/snmp/ifHCInOctets[ifIndex=3]`, `sysUpTime.0` → `/snmp/sysUpTime`. Anything else keeps its numbers: `/snmp/1.3.6.1.4.1.9.9.109.1.1.1.1.8[index=7]`. There is no MIB loader.
- **Values**: numbers stay numbers (Counter64 included); printable strings are text; binary strings (MAC addresses) are colon-separated hex.
- **Rates**: counter columns by MIB naming (`…Octets`, `…Pkts`, `…Errors`, `…Discards`) plot as per-second rate in Auto mode.
- **Walks** use GetBulk (max-repetitions 25, halved when the agent says `tooBig`), stop at the end of the subtree, and give up on an agent that goes backwards or past 20,000 values in one subtree. A root that is a single instance (`sysUpTime.0`) is fetched with a Get.
- **No answer** (wrong address, port or **community** — v2c agents ignore a wrong community silently): each request waits the timeout (3 s) and retries once, then the error strip says so and the rest of that poll is skipped.
- **Metric filter** matches the name after `/snmp/` (e.g. `^(ifHC|sysUpTime)`).
- v2c only: no v1 (no GetBulk) and no v3 (needs USM authentication and privacy).

## Troubleshooting

**"Prometheus source needs a URL"** — the URL field is empty on the profile. Fill in the full URL including `http://` or `https://` and the `/metrics` path.

**"Invalid Prometheus URL"** — malformed URL (missing scheme, bad host). Validation runs on **Save** so you see this immediately, not after a full scrape interval.

**"HTTP 404 Not Found"** on first scrape — endpoint responded but the path isn't `/metrics`. Check the exporter's docs; some use `/metrics/`, `/-/metrics`, or a custom route.

**"Scrape timed out after 15s"** — the exporter is slow to respond. Raise `scrapeIntervalSec` if the delay is normal; otherwise investigate exporter health.

**TLS handshake refused on HTTPS** — set `insecureTls: true` for self-signed labs, or supply a correct CA via your OS trust store (the adapter uses system trust by default).

**Chart shows empty box under "1 sample · waiting for change"** — normal in Rate mode; needs ≥2 raw samples (~2× scrape interval) to compute a first rate. First chart line appears on the third sample.

**Latest view shows raw `5368709120` instead of `5.0 GiB`** — the leaf name isn't matching the formatter's byte heuristic. Standard conventions (`*_bytes`, `*-bytes`, `/memory/`, `/storage/`, `/filesystem/`) are recognized out of the box; other naming (`*_mem_mb`) will render raw.

## Configuration reference

Per-profile options (Settings → Profiles → your Collector target):

| Field | Notes |
|---|---|
| Source | `mock`, `prometheus`, `influx` or `snmp`. Telegraf works with `prometheus` (its `prometheus_client` output URL) or `influx` (its `outputs.influxdb` pushes here). |
| Scrape interval | Seconds. Default 10 (5 for Mock). Minimum 1. Not used by `influx` (push). |
| URL | Required for `prometheus`. Must be `http://` or `https://`. |
| Username / Password | Basic auth. Password saved via keychain. |
| Bearer token | Takes precedence over basic auth when both set. |
| Insecure TLS | Skip server cert verification. HTTPS only; `http://` ignores this field. |
| Metric filter | Optional regex applied to metric names after scraping (for `influx`: the measurement or `measurement_field`). Invalid regex falls back to substring. |
| Listen address / Port | `influx` only. Default `127.0.0.1` / `8186`. `0.0.0.0` takes writes from your network. |
| Token | `influx` only. Optional; when set, writes without it get a 401. |
| Agent address / Port | `snmp` only. Port default `161`. |
| Community | `snmp` only. Default `public`. |
| What to walk | `snmp` only. Subtree names or OIDs, one per line. |
| Max repetitions / Timeout | `snmp` only. Defaults 25 and 3000 ms (one retry). |
| Mock host count | Mock only. Default 5; raise to pressure-test throttled CD. |
| Mock scenario | Mock only. `idle` · `busy` · `flapping` · `growing`. |

## Under the hood

Native `node:http` / `node:https` — no undici workaround needed for `rejectUnauthorized: false`, and the request shape is simple enough that pulling in `axios` or `undici` would be overkill.

- **Timer** runs outside Angular's zone. First scrape at +50 ms, then `setInterval(scrapeIntervalSec * 1000)`. Session tab wraps emitted samples in a throttled `detectChanges()` (10 Hz max) so a chatty endpoint doesn't drop frames.
- **Path convention** mirrors gNMI's list-key syntax (`/prometheus/<name>[k1=v1][k2=v2]…`) so the Latest + Graphical view code — including the formatter's `leafName` / `parentPath` / `lastListKey` helpers — works unmodified against Prometheus series.
- **Rate mode** uses the gNMI plugin's heuristic plus `*_total` (Prometheus counter convention): any leaf ending in `_total`, `-octets`, `-pkts`, `-packets`, `-count`, `-frames`, `-errors`, `-discards`, or sitting under `/counters/` plots as per-second rate.
- **Formatter** recognizes Prometheus naming on top of the OpenConfig conventions: `*_percent` → `%` unit, `*_bytes` → GiB/MiB auto-scale, `*_total` → thousands separator in Value mode.
- **Mock** is a first-class source (not test-only) because it doubles as a demo target and a UI regression harness. Every new source type lands behind the same `start(profile) → CollectorHandle` contract so the session tab stays source-agnostic.

## Not yet supported

- **Protobuf exposition format** — rarely used by exporters today; text format covers ~100 % of what you'll hit.
- **OpenMetrics-specific features** (exemplars, suffix stripping conventions) — parsed as plain text; no semantic handling yet.
- **Pushgateway**, **ServiceMonitor-style discovery**, or **relabeling** — bring the final URL yourself.
- **OTLP** — a separate source type; not on the roadmap.
- **InfluxDB queries** (Flux / InfluxQL against a running InfluxDB) — the `influx` source only receives writes.
- **On-disk retention** of scraped history — tab-lifetime only. (Planned, matches the gNMI plugin's optional retention.)

## Source

- Plugin: [`tlink-collector/src`](./src)
- Prometheus adapter + parser: [`src/services/prometheus.service.ts`](./src/services/prometheus.service.ts)
- Mock source: [`src/services/mock.service.ts`](./src/services/mock.service.ts)
- InfluxDB listener + line-protocol parser: [`src/services/influxLineProtocol.ts`](./src/services/influxLineProtocol.ts)
- SNMP: BER codec [`src/services/snmpBer.ts`](./src/services/snmpBer.ts), session + walk + poller [`src/services/snmpClient.ts`](./src/services/snmpClient.ts), OID names [`src/services/snmpNames.ts`](./src/services/snmpNames.ts)
- Formatter: [`src/services/valueFormatter.service.ts`](./src/services/valueFormatter.service.ts)
