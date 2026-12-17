/**
 * Sentry DSN for crash reports, or null for none. The DSN this code arrived
 * with (sentry.io/181876, from the initial import of the upstream project)
 * belongs to a project this app doesn't own, so every crash in a release
 * build, with its stack and paths, went to someone else's Sentry, and no
 * setting could stop it. Set this app's own DSN here to turn crash reports
 * back on; until then nothing is sent and the Sentry SDK isn't loaded.
 */
const SENTRY_DSN = null as string | null

if (SENTRY_DSN && !process.env.TLINK_DEV) {
    const { init } = String(process.type) === 'main' ? require('@sentry/electron/dist/main') : require('@sentry/electron/dist/renderer')
    let release = null
    try {
        release = require('electron').app.getVersion()
    } catch {
        release = require('@electron/remote').app.getVersion()
    }
    init({
        dsn: SENTRY_DSN,
        release,
        integrations (integrations) {
            return integrations.filter(integration => integration.name !== 'Breadcrumbs')
        },
    })
}
