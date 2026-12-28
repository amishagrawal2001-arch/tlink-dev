import { Inject, Injectable } from '@angular/core'
import { Subject, Observable } from 'rxjs'
import Color from 'color'
import { ConfigService } from '../services/config.service'
import { Theme } from '../api/theme'
import { PlatformService, PlatformTheme } from '../api/platform'
import { NewTheme } from '../theme'

@Injectable({ providedIn: 'root' })
export class ThemesService {
    get themeChanged$ (): Observable<Theme> { return this.themeChanged }
    private themeChanged = new Subject<Theme>()

    private styleElement: HTMLElement|null = null
    private rootElementStyleBackup = ''

    /** @hidden */
    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    private constructor (
        private config: ConfigService,
        private standardTheme: NewTheme,
        private platform: PlatformService,
        @Inject(Theme) private themes: Theme[],
    ) {
        this.rootElementStyleBackup = document.documentElement.style.cssText
        this.applyTheme(standardTheme)
        this.applyThemeVariables()
        config.ready$.toPromise().then(() => {
            this.applyCurrentTheme()
            this.applyThemeVariables()
            platform.themeChanged$.subscribe(() => {
                this.applyCurrentTheme()
                this.applyThemeVariables()
            })
            config.changed$.subscribe(() => {
                this.applyCurrentTheme()
                this.applyThemeVariables()
            })
        })
    }

    private getConfigStoreOrDefaults (): any {
        /// Theme service is active before the vault is unlocked and config is available
        return this.config.store ?? this.config.getDefaults()
    }

    private applyThemeVariables () {
        if (!this.findCurrentTheme().followsColorScheme) {
            document.documentElement.style.cssText = this.rootElementStyleBackup
        }

        const theme = this._getActiveColorScheme()
        const isDark = Color(theme.background).luminosity() < Color(theme.foreground).luminosity()

        function more (some, factor) {
            if (isDark) {
                return Color(some).darken(factor)
            }
            return Color(some).lighten(factor)
        }

        function less (some, factor) {
            if (!isDark) {
                return Color(some).darken(factor)
            }
            return Color(some).lighten(factor)
        }

        let background = Color(theme.background)
        if (this.getConfigStoreOrDefaults().appearance.vibrancy) {
            background = background.fade(0.6)
        }
        // const background = theme.background
        const backgroundMore = more(background.string(), 0.25).string()
        // const backgroundMore =more(theme.background, 0.25).string()
        const accentIndex = 4
        const vars: Record<string, string> = {}
        const contrastPairs: string[][] = []

        vars['--body-bg'] = background.string()
        // Chart lines: told apart also with colour blindness, in this order, on either background.
        const chartColors = isDark
            ? ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23']
            : ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17']
        chartColors.forEach((color, i) => { vars[`--chart-${i + 1}`] = color })
        if (this.findCurrentTheme().followsColorScheme) {
            vars['--bs-body-bg'] = theme.background
            vars['--bs-body-color'] = theme.foreground
            const [black, red, green, yellow, blue, purple, cyan, gray, grayDark] = theme.colors
            Object.assign(vars, {
                '--bs-black': black,
                '--bs-red': red,
                '--bs-green': green,
                '--bs-yellow': yellow,
                '--bs-blue': blue,
                '--bs-purple': purple,
                '--bs-cyan': cyan,
                '--bs-gray': gray,
                '--bs-gray-dark': grayDark,
            })
            // vars['--bs-red'] = theme.colors[9]
            // vars['--bs-green'] = theme.colors[10]
            // vars['--bs-yellow'] = theme.colors[11]
            // vars['--bs-blue'] = theme.colors[12]
            // vars['--bs-purple'] = theme.colors[13]
            // vars['--bs-cyan'] = theme.colors[14]

            contrastPairs.push(['--bs-body-bg', '--bs-body-color'])

            // Dimmed text. Darkening a tinted text colour (AdventureTime's cream)
            // makes it a strong orange, so in dark schemes it fades into the background.
            const dimmed = (factor: number): string => isDark
                ? Color(theme.foreground).mix(Color(theme.background), factor * 0.8).hsl().string()
                : more(theme.foreground, factor).string()
            vars['--theme-fg-more-2'] = dimmed(0.5)
            vars['--theme-fg-more'] = dimmed(0.25)
            vars['--theme-fg'] = theme.foreground
            vars['--theme-fg-less'] = less(theme.foreground, 0.25).string()
            vars['--theme-fg-less-2'] = less(theme.foreground, 0.5).string()
            if (isDark) {
                // Settings menu text and dock icons: the text colour itself.
                // Unset in light schemes, where the rules keep their colours.
                vars['--theme-fg-nav'] = theme.foreground
                vars['--theme-fg-nav-hover'] = vars['--theme-fg-less']
            }

            vars['--theme-bg-less-2'] = less(theme.background, 0.5).string()
            vars['--theme-bg-less'] = less(theme.background, 0.25).string()
            vars['--theme-bg'] = theme.background
            vars['--theme-bg-more'] = backgroundMore
            vars['--theme-bg-more-2'] = more(backgroundMore, 0.25).string()

            contrastPairs.push(['--theme-bg', '--theme-fg'])
            contrastPairs.push(['--theme-bg-less', '--theme-fg-less'])
            contrastPairs.push(['--theme-bg-less-2', '--theme-fg-less-2'])
            contrastPairs.push(['--theme-bg-more', '--theme-fg-more'])
            contrastPairs.push(['--theme-bg-more-2', '--theme-fg-more-2'])

            const themeColors = {
                primary: theme.colors[accentIndex],
                secondary: isDark
                    ? less(theme.background, 0.5).string()
                    : less(theme.background, 0.125).string(),
                tertiary: more(theme.background, 0.75).string(),
                warning: theme.colors[3],
                danger: theme.colors[1],
                success: theme.colors[2],
                info: theme.colors[4],
                dark: more(theme.background, 0.75).string(),
                light: more(theme.foreground, 0.5).string(),
                link: theme.colors[8], // for .btn-link
            }

            for (const [key, color] of Object.entries(themeColors)) {
                vars[`--bs-${key}-bg`] = more(color, 0.5).string()
                vars[`--bs-${key}-color`] = less(color, 0.5).string()
                vars[`--bs-${key}`] = color
                vars[`--bs-${key}-rgb`] = Color(color).rgb().array().join(', ')
                vars[`--theme-${key}-more-2`] = more(color, 1).string()
                vars[`--theme-${key}-more`] = more(color, 0.5).string()
                vars[`--theme-${key}`] = color
                vars[`--theme-${key}-less`] = less(color, 0.25).string()
                vars[`--theme-${key}-less-2`] = less(color, 0.75).string()
                vars[`--theme-${key}-fg`] = more(color, 3).string()

                vars[`--theme-${key}-active-bg`] = less(color, 1).string()
                vars[`--theme-${key}-active-fg`] = more(color, 1).string()

                contrastPairs.push([`--theme-${key}`, `--theme-${key}-fg`])
                contrastPairs.push([`--theme-${key}-active-bg`, `--theme-${key}-active-fg`])
            }

            // Link-style buttons (terminal toolbars, the SFTP panel) use
            // --bs-link-color, made from the scheme's bright black: close to
            // the background in many dark schemes (#313131 on #171717).
            contrastPairs.push(['--bs-body-bg', '--bs-link-color'])

            const switchBackground = less(theme.colors[accentIndex], 0.25).string()
            vars['--bs-form-switch-bg'] = `url("data:image/svg+xml,%3csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%27-4 -4 8 8%27%3e%3ccircle r=%273%27 fill=%27${switchBackground}%27/%3e%3c/svg%3e")`
        }

        const { appearance } = this.getConfigStoreOrDefaults()
        vars['--spaciness'] = appearance.spaciness

        const sideTabInactiveDefault = less(background.string(), 0.1).string()
        const sideTabHoverDefault = less(background.string(), 0.18).string()
        const sideTabActiveDefault = less(background.string(), 0.26).string()

        vars['--side-tab-inactive-bg'] = appearance.sideTabInactiveColor || sideTabInactiveDefault
        vars['--side-tab-hover-bg'] = appearance.sideTabHoverColor || sideTabHoverDefault
        vars['--side-tab-active-bg'] = appearance.sideTabActiveColor || sideTabActiveDefault

        const sidePanelTextDefault = vars['--theme-fg-more-2']
        const sidePanelTextActiveDefault = vars['--theme-fg']
        const sidePanelTextOverride = isDark
            ? appearance.sidePanelTextColorDark
            : appearance.sidePanelTextColorLight
        const sidePanelTextColor = sidePanelTextOverride || appearance.sidePanelTextColor || sidePanelTextDefault
        vars['--side-panel-text-color'] = sidePanelTextColor
        vars['--side-panel-text-color-active'] = sidePanelTextOverride || appearance.sidePanelTextColor || sidePanelTextActiveDefault
        if (appearance.sidePanelFontSize) {
            vars['--side-panel-font-size'] = `${appearance.sidePanelFontSize}px`
        }

        const profileAccent = Color(theme.colors?.[4] ?? theme.foreground)
        const profileBg = background.mix(profileAccent, isDark ? 0.22 : 0.14)
        const profileHoverBg = background.mix(profileAccent, isDark ? 0.3 : 0.2)
        const profileActiveBg = background.mix(profileAccent, isDark ? 0.38 : 0.26)
        const profileBorder = background.mix(profileAccent, isDark ? 0.32 : 0.2)
        const profileDisabledBg = background.mix(profileAccent, isDark ? 0.12 : 0.08)
        const profileFg = this.ensureContrast(Color(theme.foreground), profileBg)

        vars['--session-profile-bg'] = profileBg.string()
        vars['--session-profile-hover-bg'] = profileHoverBg.string()
        vars['--session-profile-active-bg'] = profileActiveBg.string()
        vars['--session-profile-border'] = profileBorder.string()
        vars['--session-profile-disabled-bg'] = profileDisabledBg.string()
        vars['--session-profile-fg'] = profileFg.string()
        vars['--session-profile-fg-muted'] = profileFg.alpha(0.6).string()
        vars['--session-profile-pill-border'] = profileFg.alpha(0.35).string()

        for (const [bg, fg] of contrastPairs) {
            const colorBg = Color(vars[bg]).hsl()
            const colorFg = Color(vars[fg]).hsl()
            const bgContrast = colorBg.contrast(colorFg)
            if (bgContrast < this.getConfigStoreOrDefaults().terminal.minimumContrastRatio) {
                vars[fg] = this.ensureContrast(colorFg, colorBg).string()
            }
        }

        for (const [key, value] of Object.entries(vars)) {
            document.documentElement.style.setProperty(key, value)
        }
        // Set in dark schemes only: clear them after a switch to a light one.
        for (const key of ['--theme-fg-nav', '--theme-fg-nav-hover']) {
            if (!(key in vars)) {
                document.documentElement.style.removeProperty(key)
            }
        }

        document.body.classList.toggle('no-animations', !this.getConfigStoreOrDefaults().accessibility.animations)
    }

    private ensureContrast (color: ReturnType<typeof Color>, against: ReturnType<typeof Color>): ReturnType<typeof Color> {
        const a = this.increaseContrast(color, against, 1.1)
        const b = this.increaseContrast(color, against, 0.9)
        return a.contrast(against) > b.contrast(against) ? a : b
    }

    private increaseContrast (color: ReturnType<typeof Color>, against: ReturnType<typeof Color>, step=1.1): ReturnType<typeof Color> {
        color = color.hsl()
        let lightness = Math.max(color.lightness(), 0.01)
        while (
            (step < 1 && lightness > 1 ||
             step > 1 && lightness < 99) &&
             color.contrast(against) < this.getConfigStoreOrDefaults().terminal.minimumContrastRatio) {
            lightness *= step
            color = color.lightness(lightness)
        }
        return color
    }

    findTheme (name: string): Theme|null {
        return this.config.enabledServices(this.themes).find(x => x.name === name) ?? null
    }

    findCurrentTheme (): Theme {
        return this.findTheme(this.getConfigStoreOrDefaults().appearance.theme) ?? this.standardTheme
    }

    /// @hidden
    _getActiveColorScheme (): any {
        let theme: PlatformTheme = 'dark'
        if (this.getConfigStoreOrDefaults().appearance.colorSchemeMode === 'light') {
            theme = 'light'
        } else if (this.getConfigStoreOrDefaults().appearance.colorSchemeMode === 'auto') {
            theme = this.platform.getTheme()
        }

        if (theme === 'light') {
            return this.getConfigStoreOrDefaults().terminal.lightColorScheme
        } else {
            return this.getConfigStoreOrDefaults().terminal.colorScheme
        }
    }

    applyTheme (theme: Theme): void {
        if (!this.styleElement) {
            this.styleElement = document.createElement('style')
            this.styleElement.setAttribute('id', 'theme')
            document.querySelector('head')!.appendChild(this.styleElement)
        }
        this.styleElement.textContent = theme.css
        document.querySelector('style#custom-css')!.innerHTML = this.getConfigStoreOrDefaults().appearance.css
        this.themeChanged.next(theme)
    }

    private applyCurrentTheme (): void {
        this.applyTheme(this.findCurrentTheme())
    }
}
