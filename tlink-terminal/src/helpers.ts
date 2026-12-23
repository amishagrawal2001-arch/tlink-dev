import { TerminalColorScheme } from './api/interfaces'
import { ConfigService, ThemesService } from 'tlink-core'

export function getTerminalBackgroundColor (
    config: ConfigService,
    themes: ThemesService,
    scheme?: TerminalColorScheme,
): string|null {
    const appTheme = themes.findCurrentTheme()
    const appColorScheme = themes._getActiveColorScheme() as TerminalColorScheme

    // Use non transparent background when:
    // - legacy theme and user choses colorScheme based BG
    // - or new theme but profile-specific scheme is used
    const shouldUseCSBackground =
        !appTheme.followsColorScheme && config.store.terminal.background === 'colorScheme'
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        || appTheme.followsColorScheme && scheme?.name !== appColorScheme.name

    return shouldUseCSBackground && scheme ? scheme.background : null
}

/**
 * The background to give xterm when the app's own background shows through.
 * Fully transparent, but with the real colour in it: xterm ignores the
 * transparency when it works out text contrast and the selection colour, so
 * plain #00000000 made it treat light themes as black.
 */
export function getTransparentBackgroundColor (
    themes: ThemesService,
    scheme: TerminalColorScheme,
): string {
    const appTheme = themes.findCurrentTheme()
    const background = appTheme.followsColorScheme ? scheme.background : appTheme.terminalBackground
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(background.trim())?.[1]
    if (!hex) {
        return '#00000000'
    }
    return `#${hex.length === 3 ? hex.replace(/./g, '$&$&') : hex}00`
}
