import { chartGeometry } from './chart'
import { TelemetryLine, TelemetryViews } from './views'

export interface TelemetryReportOptions {
    /** What kind of source: "gNMI", "Prometheus"… */
    kind: string
    name: string
    /** Shown at the top: name and value. */
    facts: [string, string][]
    /** A table of its own, e.g. the subscriptions. */
    table?: { title: string, columns: string[], rows: string[][] }
}

/** More rows than this make a file that no browser opens well. */
const MAX_ROWS = 5000

function escape (text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** `user:password@` of a URL has no place in a file that is made to be sent to others. */
export function withoutCredentials (url: string): string {
    return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i, '$1')
}

function drawing (line: TelemetryLine, className: string): string {
    const g = chartGeometry([line], 2)
    if (!g?.shapes[0].line) { return '' }
    const grid = className === 'spark' ? '' : g.yTicks.map(t => `<line class="grid" x1="0" x2="100" y1="${t.at.toFixed(1)}" y2="${t.at.toFixed(1)}"/>`).join('')
    return `<svg class="${className}" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${grid}<path class="area" d="${g.shapes[0].area}"/><path class="line" d="${g.shapes[0].line}"/></svg>`
}

const STYLE = `
:root { color-scheme: light dark; --bg: #f7f8fa; --panel: #fff; --line: #d5dae1; --text: #1d232b; --muted: #5c6673; --chart: #257de0; }
@media (prefers-color-scheme: dark) { :root { --bg: #11151a; --panel: #1a2028; --line: #2c3540; --text: #e6eaf0; --muted: #98a3b0; --chart: #338ced; } }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 1400px; padding: 28px max(16px, 3vw); background: var(--bg); color: var(--text); font: 13px/1.5 -apple-system, 'Segoe UI', Roboto, sans-serif; }
h1 { margin: 0 0 16px; font-size: 24px; } h2 { margin: 32px 0 10px; font-size: 17px; }
.path, td.value { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; }
dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin: 0; padding: 14px 16px; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; }
dt { color: var(--muted); font-size: 11.5px; } dd { margin: 0; font-weight: 600; overflow-wrap: anywhere; }
.wide { overflow-x: auto; } table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
th, td { padding: 5px 10px; border-bottom: 1px solid var(--line); text-align: left; } th { color: var(--muted); font-size: 11.5px; }
.n { text-align: right; } .group td { padding-top: 16px; } .group .path, .muted, small { color: var(--muted); font-weight: 400; } .path { overflow-wrap: anywhere; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 10px; }
.card { padding: 10px 12px; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; break-inside: avoid; } .card b { display: block; font-size: 20px; margin: 2px 0 6px; }
.edges { display: flex; justify-content: space-between; color: var(--muted); font-size: 11px; }
svg { display: block; width: 100%; overflow: visible; } .spark { width: 110px; height: 20px; } .chart { height: 80px; }
.line { fill: none; stroke: var(--chart); stroke-width: 2; vector-effect: non-scaling-stroke; } .spark .line { stroke-width: 1.5; } .area { fill: var(--chart); opacity: .12; } .grid { stroke: var(--line); vector-effect: non-scaling-stroke; }
footer { margin-top: 36px; color: var(--muted); }
`

/** What a telemetry tab holds as one HTML file that needs nothing else. */
export function telemetryReport (views: TelemetryViews, options: TelemetryReportOptions): string {
    const latest = views.latestRows(MAX_ROWS)
    const metric = views.currentMetric
    const { cards, hidden } = views.cards
    const facts: [string, string][] = [
        ...options.facts,
        ['Paths', views.size.toLocaleString('en-US')],
        ['Values received', views.received.toLocaleString('en-US')],
        ['Made', new Date(views.now).toLocaleString()],
    ]
    const { table } = options
    const value = (v: { value: string, unit: string }) => `${escape(v.value)}${v.unit ? ` <small>${escape(v.unit)}</small>` : ''}`
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${escape(options.name)} – ${escape(options.kind)} report</title><style>${STYLE}</style></head><body>
<h1>${escape(options.name)} <small>${escape(options.kind)} report</small></h1>
<dl>${facts.map(([k, v]) => `<div><dt>${escape(k)}</dt><dd>${escape(v)}</dd></div>`).join('')}</dl>
${table ? `<h2>${escape(table.title)}</h2>${table.rows.length ? `<div class="wide"><table><thead><tr>${table.columns.map(c => `<th>${escape(c)}</th>`).join('')}</tr></thead><tbody>${
        table.rows.map(r => `<tr>${r.map((c, i) => `<td${i ? '' : ' class="path"'}>${escape(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="muted">None.</p>'}` : ''}
${metric && cards.length ? `<h2>${escape(views.metricLabel(metric))}</h2><div class="cards">${cards.map(card => {
        const g = chartGeometry([card.line], 2)
        return `<div class="card"><span class="path">${escape(card.label)}</span><b>${value(card.value)}</b>${drawing(card.line, 'chart')}<div class="edges"><span>${
            g ? `${escape(g.yTicks[0].label)} – ${escape(g.yTicks[g.yTicks.length - 1].label)} ${escape(card.line.scale.unit)}` : ''}</span><span>${escape(card.note)}</span></div></div>`
    }).join('')}</div>${hidden ? `<p class="muted">${hidden} more aren't shown.</p>` : ''}` : ''}
<h2>Latest values</h2>
${latest.total ? `<div class="wide"><table><thead><tr><th>Name</th><th>History</th><th class="n">Value</th><th class="n">Change</th><th class="n">Age</th></tr></thead><tbody>${latest.groups.map(group =>
        `<tr class="group"><td colspan="5">${group.label ? `<strong>${escape(group.label)}</strong> ` : ''}<span class="path">${escape(group.path)}</span></td></tr>${group.rows.map(row =>
            `<tr><td class="path">${escape(row.name)}</td><td>${drawing(row.line, 'spark')}</td><td class="n value">${value(row.value)}</td><td class="n">${escape(row.delta.label)}</td><td class="n">${escape(row.age)}</td></tr>`).join('')}`).join('')}</tbody></table></div>
${latest.hidden ? `<p class="muted">${latest.hidden} more values aren't in this report. Filter first to choose which ones are.</p>` : ''}` : '<p class="muted">Nothing received yet.</p>'}
<footer>Made with NexTerm</footer>
</body></html>`
}

/** Offers the report as a download. */
export function downloadReport (html: string, kind: string, name: string): string {
    const now = new Date()
    const two = (n: number) => String(n).padStart(2, '0')
    const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
    const file = `${kind}-${name || 'report'}-${stamp}.html`.replace(/[^\w.-]+/g, '_')
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
    const link = document.createElement('a')
    link.href = url
    link.download = file
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return file
}
