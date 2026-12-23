import { contextBridge, ipcRenderer } from 'electron';

export interface TerminalConfig {
  deviceId: string;
  serverUrl: string;
  hubCode: string;
  outletName: string;
  authToken: string | null;
}

export interface DiscoveredHub {
  instanceName: string;
  hubCode: string;
  outletCode: string;
  outletName: string;
  apiVersion: string;
  initialized: boolean;
  source?: 'mdns' | 'loopback';
  host: string;
  port: number;
  url: string;
  lastSeenAt: string;
}

contextBridge.exposeInMainWorld('rasavaElectron', {
  getConfig: (): Promise<TerminalConfig> => ipcRenderer.invoke('rasava:get-config'),
  saveConfig: (patch: Partial<TerminalConfig>): Promise<TerminalConfig> =>
    ipcRenderer.invoke('rasava:save-config', patch),
  discoverServers: (rescan = false): Promise<DiscoveredHub[]> =>
    ipcRenderer.invoke('rasava:discover-servers', rescan),
  probeServer: (url: string): Promise<{ ok: boolean; url?: string; health?: unknown; error?: string }> =>
    ipcRenderer.invoke('rasava:probe-server', url),
  listOsPrinters: (): Promise<Array<{ name: string; displayName: string; isDefault: boolean }>> =>
    ipcRenderer.invoke('rasava:list-os-printers'),
  printHtml: (args: { html: string; deviceName?: string; silent?: boolean }): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('rasava:print-html', args),
  onMdnsUpdated: (cb: (hubs: DiscoveredHub[]) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, hubs: DiscoveredHub[]) => cb(hubs);
    ipcRenderer.on('rasava:mdns-updated', handler);
    return () => ipcRenderer.removeListener('rasava:mdns-updated', handler);
  },
  getWindowState: (): Promise<{
    isFullScreen: boolean;
    isMaximized: boolean;
    keepAwake: boolean;
  }> => ipcRenderer.invoke('rasava:get-window-state'),
  toggleFullscreen: (): Promise<boolean> => ipcRenderer.invoke('rasava:toggle-fullscreen'),
  minimizeWindow: (): Promise<void> => ipcRenderer.invoke('rasava:minimize-window'),
  toggleMaximizeWindow: (): Promise<boolean> =>
    ipcRenderer.invoke('rasava:toggle-maximize-window'),
  closeWindow: (): Promise<void> => ipcRenderer.invoke('rasava:close-window'),
  setKeepAwake: (enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke('rasava:set-keep-awake', enabled),
  notify: (args: { title: string; body: string }): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('rasava:notify', args),
  sendRawEscPos: (args: {
    host: string;
    port?: number;
    bytesBase64: string;
  }): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('rasava:send-raw-escpos', args),
  saveTextFile: (args: {
    defaultName: string;
    content: string;
    filters?: Array<{ name: string; extensions: string[] }>;
  }): Promise<{ saved: boolean; filePath?: string }> =>
    ipcRenderer.invoke('rasava:save-text-file', args),
  onWindowStateChanged: (
    cb: (state: { isFullScreen: boolean; isMaximized: boolean; keepAwake: boolean }) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      state: { isFullScreen: boolean; isMaximized: boolean; keepAwake: boolean }
    ) => cb(state);
    ipcRenderer.on('rasava:window-state', handler);
    return () => ipcRenderer.removeListener('rasava:window-state', handler);
  },
  onOpenSettings: (cb: () => void): (() => void) => {
    const handler = () => cb();
    ipcRenderer.on('rasava:open-settings', handler);
    return () => ipcRenderer.removeListener('rasava:open-settings', handler);
  },
  onOpenServerConfig: (cb: () => void): (() => void) => {
    const handler = () => cb();
    ipcRenderer.on('rasava:open-server-config', handler);
    return () => ipcRenderer.removeListener('rasava:open-server-config', handler);
  },
});
