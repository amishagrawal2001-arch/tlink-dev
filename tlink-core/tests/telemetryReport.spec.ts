import { telemetryReport, withoutCredentials } from '../src/telemetry/report'
import { TelemetryViews } from '../src/telemetry/views'

test('a report has every value, and nothing in it runs', () => {
    const views = new TelemetryViews()
    for (let s = 0; s < 3; s++) {
        for (let i = 0; i < 400; i++) { views.add({ path: `/interfaces/interface[name=et-0/0/${i}]/state/counters/in-octets`, value: s * i * 1000, kind: 'update', timestampNs: (Date.now() + s * 1000) * 1e6 }) }
    }
    views.add({ path: '/system/state/hostname', value: '<script>alert(1)</script>', kind: 'update', timestampNs: Date.now() * 1e6 })
    const html = telemetryReport(views, { kind: 'gNMI', name: 'switch-1 & co', facts: [['Target', 'switch-1:32767']], table: { title: 'Subscriptions', columns: ['Path', 'Mode'], rows: [['/interfaces', 'STREAM']] } })
    expect(html).toContain('<strong>et-0/0/399</strong>')
    expect(html.match(/<svg class="spark"/g)).toHaveLength(400)
    expect(html).not.toContain('<script')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('switch-1 &amp; co')
    expect(html).not.toMatch(/tlink|https?:/i)
})

test('a URL loses its login', () => {
    expect(withoutCredentials('http://user:p%40ss@host:9090/metrics?a=b@c')).toBe('http://host:9090/metrics?a=b@c')
    expect(withoutCredentials('http://host/metrics?mail=a@b')).toBe('http://host/metrics?mail=a@b')
})
