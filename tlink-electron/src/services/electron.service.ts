import { Injectable } from '@angular/core'
import { App, IpcRenderer, Shell, Dialog, GlobalShortcut, Screen, AutoUpdater, TouchBar, BrowserWindow, Menu, MenuItem, PowerSaveBlocker, NativeTheme } from 'electron'
import * as remote from '@electron/remote'

export interface MessageBoxResponse {
    response: number
    checkboxChecked?: boolean
}

@Injectable({ providedIn: 'root' })
export class ElectronService {
    app: App
    ipcRenderer: IpcRenderer
    shell: Shell
    dialog: Dialog
    globalShortcut: GlobalShortcut
    screen: Screen
    process: any
    autoUpdater: AutoUpdater
    powerSaveBlocker: PowerSaveBlocker
    nativeTheme: NativeTheme
    TouchBar: typeof TouchBar
    BrowserWindow: typeof BrowserWindow
    Menu: typeof Menu
    MenuItem: typeof MenuItem

    /** @hidden */
    private constructor () {
        const electron = require('electron')
        this.shell = electron.shell
        this.ipcRenderer = electron.ipcRenderer

        this.process = remote.getGlobal('process')
        this.app = remote.app
        this.screen = remote.screen
        this.dialog = remote.dialog
        this.globalShortcut = remote.globalShortcut
        this.autoUpdater = remote.autoUpdater
        this.powerSaveBlocker = remote.powerSaveBlocker
        this.TouchBar = remote.TouchBar
        this.BrowserWindow = remote.BrowserWindow
        this.Menu = remote.Menu
        this.MenuItem = remote.MenuItem
        this.nativeTheme = remote.nativeTheme
    }

    /** Runs a handler in the main process. If it fails, the error carries the handler's own message, without Electron's words in front. */
    async invoke (channel: string, ...args: unknown[]): Promise<any> {
        try {
            return await this.ipcRenderer.invoke(channel, ...args)
        } catch (error) {
            throw new Error(String(error.message).replace(/^Error invoking remote method '[^']*': (?:\w*Error\w*: )?/, ''))
        }
    }
}
