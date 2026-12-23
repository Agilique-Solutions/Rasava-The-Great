import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('rasavaElectron', {
    getConfig: () => ipcRenderer.invoke('rasava:get-config'),
    saveConfig: (patch) => ipcRenderer.invoke('rasava:save-config', patch),
    discoverServers: (rescan = false) => ipcRenderer.invoke('rasava:discover-servers', rescan),
    probeServer: (url) => ipcRenderer.invoke('rasava:probe-server', url),
    listOsPrinters: () => ipcRenderer.invoke('rasava:list-os-printers'),
    printHtml: (args) => ipcRenderer.invoke('rasava:print-html', args),
    onMdnsUpdated: (cb) => {
        const handler = (_event, hubs) => cb(hubs);
        ipcRenderer.on('rasava:mdns-updated', handler);
        return () => ipcRenderer.removeListener('rasava:mdns-updated', handler);
    },
    getWindowState: () => ipcRenderer.invoke('rasava:get-window-state'),
    toggleFullscreen: () => ipcRenderer.invoke('rasava:toggle-fullscreen'),
    minimizeWindow: () => ipcRenderer.invoke('rasava:minimize-window'),
    toggleMaximizeWindow: () => ipcRenderer.invoke('rasava:toggle-maximize-window'),
    closeWindow: () => ipcRenderer.invoke('rasava:close-window'),
    setKeepAwake: (enabled) => ipcRenderer.invoke('rasava:set-keep-awake', enabled),
    notify: (args) => ipcRenderer.invoke('rasava:notify', args),
    sendRawEscPos: (args) => ipcRenderer.invoke('rasava:send-raw-escpos', args),
    saveTextFile: (args) => ipcRenderer.invoke('rasava:save-text-file', args),
    onWindowStateChanged: (cb) => {
        const handler = (_event, state) => cb(state);
        ipcRenderer.on('rasava:window-state', handler);
        return () => ipcRenderer.removeListener('rasava:window-state', handler);
    },
    onOpenSettings: (cb) => {
        const handler = () => cb();
        ipcRenderer.on('rasava:open-settings', handler);
        return () => ipcRenderer.removeListener('rasava:open-settings', handler);
    },
    onOpenServerConfig: (cb) => {
        const handler = () => cb();
        ipcRenderer.on('rasava:open-server-config', handler);
        return () => ipcRenderer.removeListener('rasava:open-server-config', handler);
    },
});
