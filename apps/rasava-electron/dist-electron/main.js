import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, powerSaveBlocker, screen, } from 'electron';
import { Bonjour } from 'bonjour-service';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
let mainWindow = null;
let bonjourInstance = null;
let bonjourBrowser = null;
let bonjourRequeryTimer = null;
let powerSaveBlockerId = null;
const mdnsHubs = new Map();
const loopbackHubs = new Map();
function windowStateFilePath() {
    return path.join(app.getPath('userData'), 'rasava-window-state.json');
}
function readWindowState() {
    const fallback = { width: 1360, height: 860 };
    const file = windowStateFilePath();
    if (!fs.existsSync(file))
        return fallback;
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        const width = Math.max(1024, Number(parsed.width) || 1360);
        const height = Math.max(700, Number(parsed.height) || 860);
        const state = {
            width,
            height,
            isMaximized: Boolean(parsed.isMaximized),
            isFullScreen: Boolean(parsed.isFullScreen),
        };
        if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
            const display = screen.getDisplayMatching({
                x: parsed.x,
                y: parsed.y,
                width,
                height,
            });
            const wa = display.workArea;
            if (parsed.x >= wa.x - 100 &&
                parsed.x <= wa.x + wa.width - 200 &&
                parsed.y >= wa.y - 40 &&
                parsed.y <= wa.y + wa.height - 150) {
                state.x = parsed.x;
                state.y = parsed.y;
            }
        }
        return state;
    }
    catch {
        return fallback;
    }
}
function saveWindowState(win) {
    if (win.isDestroyed())
        return;
    const bounds = win.getNormalBounds();
    const next = {
        width: bounds.width,
        height: bounds.height,
        x: bounds.x,
        y: bounds.y,
        isMaximized: win.isMaximized(),
        isFullScreen: win.isFullScreen(),
    };
    try {
        const file = windowStateFilePath();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
    }
    catch {
        // ignore transient write errors on shutdown
    }
}
function broadcastWindowState() {
    if (!mainWindow || mainWindow.isDestroyed())
        return;
    mainWindow.webContents.send('rasava:window-state', {
        isFullScreen: mainWindow.isFullScreen(),
        isMaximized: mainWindow.isMaximized(),
        keepAwake: powerSaveBlockerId !== null && powerSaveBlocker.isStarted(powerSaveBlockerId),
    });
}
function configFilePath() {
    return path.join(app.getPath('userData'), 'rasava-terminal-config.json');
}
function readConfig() {
    const file = configFilePath();
    if (fs.existsSync(file)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
            return {
                deviceId: parsed.deviceId || crypto.randomUUID(),
                serverUrl: parsed.serverUrl || '',
                hubCode: parsed.hubCode || '',
                outletName: parsed.outletName || '',
                authToken: parsed.authToken ?? null,
            };
        }
        catch {
            // fall through to recreate clean config
        }
    }
    const initial = {
        deviceId: crypto.randomUUID(),
        serverUrl: '',
        hubCode: '',
        outletName: '',
        authToken: null,
    };
    writeConfig(initial);
    return initial;
}
function writeConfig(cfg) {
    const file = configFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2), 'utf8');
}
function pickIpv4Address(service) {
    const addresses = service.addresses ?? [];
    const lanIpv4 = addresses.find((addr) => addr.includes('.') && !addr.startsWith('127.') && !addr.startsWith('169.254.'));
    if (lanIpv4)
        return lanIpv4;
    const anyIpv4 = addresses.find((addr) => addr.includes('.'));
    if (anyIpv4)
        return anyIpv4;
    const refererAddress = service.referer?.address;
    if (refererAddress && refererAddress.includes('.'))
        return refererAddress;
    return service.host.replace(/\.$/, '');
}
function serviceToHub(service) {
    const txt = (service.txt ?? {});
    const port = Number(txt.port || service.port || 8443);
    const host = pickIpv4Address(service);
    if (!host || !port)
        return null;
    const hubCode = txt.hub_code || service.name;
    return {
        instanceName: service.name,
        hubCode,
        outletCode: txt.outlet_code || '',
        outletName: txt.outlet_name || service.name,
        apiVersion: txt.api_version || '',
        initialized: txt.initialized !== 'false',
        source: 'mdns',
        host,
        port,
        url: `http://${host}:${port}`,
        lastSeenAt: new Date().toISOString(),
    };
}
function getMergedHubs() {
    return [...loopbackHubs.values(), ...mdnsHubs.values()];
}
function broadcastHubs() {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('rasava:mdns-updated', getMergedHubs());
    }
}
function collectLocalCandidatePorts() {
    const ports = new Set([8443]);
    const envPort = Number(process.env.RASAVA_PORT);
    if (Number.isInteger(envPort) && envPort > 0 && envPort <= 65535) {
        ports.add(envPort);
    }
    try {
        const cfgUrl = readConfig().serverUrl;
        if (cfgUrl) {
            const parsedUrl = new URL(cfgUrl);
            if ((parsedUrl.hostname === '127.0.0.1' || parsedUrl.hostname === 'localhost') &&
                parsedUrl.port) {
                const savedPort = Number(parsedUrl.port);
                if (Number.isInteger(savedPort) && savedPort > 0 && savedPort <= 65535) {
                    ports.add(savedPort);
                }
            }
        }
    }
    catch {
        // ignore malformed saved URL
    }
    const beaconPath = path.join(os.tmpdir(), 'rasava-local-hub.json');
    try {
        if (fs.existsSync(beaconPath)) {
            const parsed = JSON.parse(fs.readFileSync(beaconPath, 'utf8'));
            const beaconPort = Number(parsed.port);
            if (Number.isInteger(beaconPort) && beaconPort > 0 && beaconPort <= 65535) {
                ports.add(beaconPort);
            }
        }
    }
    catch {
        // ignore invalid or stale beacon file
    }
    return Array.from(ports);
}
function probeLocalPort(port) {
    return new Promise((resolve) => {
        const req = http.get({
            host: '127.0.0.1',
            port,
            path: '/health',
            timeout: 1500,
        }, (res) => {
            if ((res.statusCode ?? 500) < 200 || (res.statusCode ?? 500) >= 300) {
                res.resume();
                resolve(null);
                return;
            }
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
                body += chunk;
            });
            res.on('end', () => {
                try {
                    const health = JSON.parse(body);
                    if (health.status !== 'ok') {
                        resolve(null);
                        return;
                    }
                    const initialized = Boolean(health.initialized);
                    const hubCode = health.hub_code || 'rasava-setup';
                    resolve({
                        instanceName: `local-loopback-${port}`,
                        hubCode,
                        outletCode: initialized ? '' : 'SETUP',
                        outletName: initialized
                            ? `This Device (${hubCode})`
                            : 'Rasava Setup Hub (This Device)',
                        apiVersion: health.api_version || '',
                        initialized,
                        source: 'loopback',
                        host: '127.0.0.1',
                        port,
                        url: `http://127.0.0.1:${port}`,
                        lastSeenAt: new Date().toISOString(),
                    });
                }
                catch {
                    resolve(null);
                }
            });
        });
        req.on('timeout', () => {
            req.destroy();
            resolve(null);
        });
        req.on('error', () => {
            resolve(null);
        });
    });
}
async function refreshLoopbackHubs() {
    const ports = collectLocalCandidatePorts();
    const results = await Promise.all(ports.map((port) => probeLocalPort(port)));
    const prevSnapshot = Array.from(loopbackHubs.values())
        .map((h) => `${h.instanceName}|${h.url}|${h.hubCode}|${h.initialized}`)
        .sort()
        .join(';');
    loopbackHubs.clear();
    for (const hub of results) {
        if (hub) {
            loopbackHubs.set(hub.instanceName, hub);
        }
    }
    const nextSnapshot = Array.from(loopbackHubs.values())
        .map((h) => `${h.instanceName}|${h.url}|${h.hubCode}|${h.initialized}`)
        .sort()
        .join(';');
    return prevSnapshot !== nextSnapshot;
}
function startMdnsBrowser(recreateInstance = false) {
    if (bonjourRequeryTimer) {
        clearInterval(bonjourRequeryTimer);
        bonjourRequeryTimer = null;
    }
    if (bonjourBrowser) {
        try {
            bonjourBrowser.stop();
        }
        catch {
            // ignore stop errors
        }
        bonjourBrowser = null;
    }
    if (recreateInstance && bonjourInstance) {
        try {
            bonjourInstance.destroy();
        }
        catch {
            // ignore destroy errors
        }
        bonjourInstance = null;
        mdnsHubs.clear();
    }
    if (!bonjourInstance) {
        try {
            // multicast-dns forwards socket options such as reuseAddr/loopback that ServiceConfig omits from its d.ts.
            bonjourInstance = new Bonjour({ reuseAddr: true, loopback: true }, (err) => {
                console.warn('[mDNS]', err.message);
            });
        }
        catch (err) {
            console.warn('[mDNS]', err instanceof Error ? err.message : err);
            bonjourInstance = null;
            return;
        }
    }
    const handleUpOrUpdate = (service) => {
        const hub = serviceToHub(service);
        if (hub) {
            mdnsHubs.set(hub.instanceName, hub);
            broadcastHubs();
        }
    };
    try {
        bonjourBrowser = bonjourInstance.find({ type: 'rasava-hub' }, handleUpOrUpdate);
        bonjourBrowser.on('srv-update', handleUpOrUpdate);
        bonjourBrowser.on('txt-update', handleUpOrUpdate);
        bonjourBrowser.on('down', (service) => {
            mdnsHubs.delete(service.name);
            broadcastHubs();
        });
    }
    catch (err) {
        console.warn('[mDNS]', err instanceof Error ? err.message : err);
    }
    bonjourRequeryTimer = setInterval(() => {
        try {
            bonjourBrowser?.update();
        }
        catch {
            // ignore transient socket errors during interface changes
        }
        void refreshLoopbackHubs().then((changed) => {
            if (changed)
                broadcastHubs();
        });
    }, 2500);
}
function installAppMenu() {
    const menu = Menu.buildFromTemplate([
        {
            label: 'Rasava',
            submenu: [
                {
                    label: 'Settings',
                    accelerator: 'CmdOrCtrl+,',
                    click: () => {
                        if (mainWindow && !mainWindow.isDestroyed()) {
                            mainWindow.webContents.send('rasava:open-settings');
                        }
                    },
                },
                {
                    label: 'LAN Hub Connection',
                    accelerator: 'CmdOrCtrl+Shift+H',
                    click: () => {
                        if (mainWindow && !mainWindow.isDestroyed()) {
                            mainWindow.webContents.send('rasava:open-server-config');
                        }
                    },
                },
                { type: 'separator' },
                { role: 'quit' },
            ],
        },
        { role: 'editMenu' },
        {
            label: 'View',
            submenu: [
                { role: 'reload' },
                { role: 'toggleDevTools' },
                { type: 'separator' },
                {
                    label: 'Toggle Fullscreen (Kiosk)',
                    accelerator: 'F11',
                    click: () => {
                        if (mainWindow && !mainWindow.isDestroyed()) {
                            mainWindow.setFullScreen(!mainWindow.isFullScreen());
                        }
                    },
                },
                { role: 'resetZoom' },
                { role: 'zoomIn' },
                { role: 'zoomOut' },
            ],
        },
    ]);
    Menu.setApplicationMenu(menu);
}
function createWindow() {
    const winState = readWindowState();
    mainWindow = new BrowserWindow({
        width: winState.width,
        height: winState.height,
        x: winState.x,
        y: winState.y,
        minWidth: 1024,
        minHeight: 700,
        title: 'Rasava Orbit',
        backgroundColor: '#f1f4f7',
        frame: false,
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, 'preload.mjs'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
        },
    });
    if (winState.isMaximized) {
        mainWindow.maximize();
    }
    if (winState.isFullScreen) {
        mainWindow.setFullScreen(true);
    }
    let persistTimer = null;
    const schedulePersist = () => {
        if (persistTimer)
            clearTimeout(persistTimer);
        persistTimer = setTimeout(() => {
            if (mainWindow)
                saveWindowState(mainWindow);
        }, 250);
    };
    mainWindow.on('resize', schedulePersist);
    mainWindow.on('move', schedulePersist);
    mainWindow.on('enter-full-screen', () => {
        schedulePersist();
        broadcastWindowState();
    });
    mainWindow.on('leave-full-screen', () => {
        schedulePersist();
        broadcastWindowState();
    });
    mainWindow.on('maximize', () => {
        schedulePersist();
        broadcastWindowState();
    });
    mainWindow.on('unmaximize', () => {
        schedulePersist();
        broadcastWindowState();
    });
    mainWindow.on('close', () => {
        if (persistTimer)
            clearTimeout(persistTimer);
        if (mainWindow)
            saveWindowState(mainWindow);
    });
    const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173';
    const distIndex = path.join(__dirname, '..', 'dist', 'index.html');
    const isDev = process.argv.includes('--dev') || process.env.RASAVA_ELECTRON_DEV === '1';
    if (!app.isPackaged && isDev) {
        void mainWindow.loadURL(devUrl);
    }
    else if (!app.isPackaged && !fs.existsSync(distIndex)) {
        void mainWindow.loadURL(devUrl);
    }
    else if (fs.existsSync(distIndex)) {
        void mainWindow.loadFile(distIndex);
    }
    else {
        void mainWindow.loadURL(devUrl);
    }
}
ipcMain.handle('rasava:get-config', () => readConfig());
ipcMain.handle('rasava:save-config', (_event, patch) => {
    const next = {
        ...readConfig(),
        ...patch,
    };
    writeConfig(next);
    return next;
});
ipcMain.handle('rasava:discover-servers', async (_event, rescan = false) => {
    if (rescan && mdnsHubs.size === 0) {
        // Recreate sockets when rescanning with empty mDNS cache so network adapter changes take effect.
        startMdnsBrowser(true);
    }
    else if (rescan || !bonjourBrowser) {
        startMdnsBrowser(false);
        try {
            bonjourBrowser?.update();
        }
        catch {
            // ignore query errors
        }
    }
    await refreshLoopbackHubs();
    if (rescan && getMergedHubs().length === 0) {
        // Allow a brief window for LAN mDNS responses when no loopback hub exists.
        for (let i = 0; i < 12; i += 1) {
            if (i === 4) {
                try {
                    bonjourBrowser?.update();
                }
                catch {
                    // ignore query errors
                }
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
            if (getMergedHubs().length > 0)
                break;
        }
    }
    broadcastHubs();
    return getMergedHubs();
});
ipcMain.handle('rasava:probe-server', async (_event, rawUrl) => {
    const cleanUrl = rawUrl.trim().replace(/\/+$/, '');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
        const res = await fetch(`${cleanUrl}/health`, { signal: controller.signal });
        if (!res.ok) {
            return { ok: false, error: `HTTP ${res.status}` };
        }
        const health = await res.json();
        return { ok: true, url: cleanUrl, health };
    }
    catch (err) {
        return {
            ok: false,
            error: err instanceof Error ? err.message : 'Unable to reach server',
        };
    }
    finally {
        clearTimeout(timer);
    }
});
ipcMain.handle('rasava:list-os-printers', async () => {
    if (!mainWindow || mainWindow.isDestroyed())
        return [];
    return mainWindow.webContents.getPrintersAsync();
});
ipcMain.handle('rasava:print-html', async (_event, args) => {
    const printWin = new BrowserWindow({
        show: false,
        webPreferences: {
            sandbox: true,
        },
    });
    try {
        await printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(args.html)}`);
        await new Promise((resolve, reject) => {
            printWin.webContents.print({
                silent: args.silent ?? true,
                printBackground: true,
                deviceName: args.deviceName,
            }, (success, failureReason) => {
                if (success)
                    resolve();
                else
                    reject(new Error(failureReason || 'Print failed'));
            });
        });
        return { ok: true };
    }
    finally {
        if (!printWin.isDestroyed())
            printWin.close();
    }
});
ipcMain.handle('rasava:get-window-state', () => ({
    isFullScreen: mainWindow ? mainWindow.isFullScreen() : false,
    isMaximized: mainWindow ? mainWindow.isMaximized() : false,
    keepAwake: powerSaveBlockerId !== null && powerSaveBlocker.isStarted(powerSaveBlockerId),
}));
ipcMain.handle('rasava:toggle-fullscreen', () => {
    if (!mainWindow || mainWindow.isDestroyed())
        return false;
    const next = !mainWindow.isFullScreen();
    mainWindow.setFullScreen(next);
    return next;
});
ipcMain.handle('rasava:minimize-window', () => {
    if (!mainWindow || mainWindow.isDestroyed())
        return;
    mainWindow.minimize();
});
ipcMain.handle('rasava:toggle-maximize-window', () => {
    if (!mainWindow || mainWindow.isDestroyed())
        return false;
    if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
    }
    else {
        mainWindow.maximize();
    }
    return mainWindow.isMaximized();
});
ipcMain.handle('rasava:close-window', () => {
    if (!mainWindow || mainWindow.isDestroyed())
        return;
    mainWindow.close();
});
ipcMain.handle('rasava:set-keep-awake', (_event, enabled) => {
    if (enabled) {
        if (powerSaveBlockerId === null || !powerSaveBlocker.isStarted(powerSaveBlockerId)) {
            powerSaveBlockerId = powerSaveBlocker.start('prevent-display-sleep');
        }
    }
    else if (powerSaveBlockerId !== null) {
        if (powerSaveBlocker.isStarted(powerSaveBlockerId)) {
            powerSaveBlocker.stop(powerSaveBlockerId);
        }
        powerSaveBlockerId = null;
    }
    broadcastWindowState();
    return powerSaveBlockerId !== null && powerSaveBlocker.isStarted(powerSaveBlockerId);
});
ipcMain.handle('rasava:notify', (_event, args) => {
    if (!Notification.isSupported())
        return { ok: false };
    const n = new Notification({
        title: args.title,
        body: args.body,
    });
    n.on('click', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized())
                mainWindow.restore();
            mainWindow.focus();
        }
    });
    n.show();
    return { ok: true };
});
ipcMain.handle('rasava:send-raw-escpos', async (_event, args) => {
    const port = args.port || 9100;
    const payload = Buffer.from(args.bytesBase64, 'base64');
    return new Promise((resolve) => {
        const socket = net.createConnection({ host: args.host, port });
        socket.setTimeout(3500);
        socket.on('connect', () => {
            socket.write(payload, () => {
                socket.end();
                resolve({ ok: true });
            });
        });
        socket.on('timeout', () => {
            socket.destroy();
            resolve({ ok: false, error: `Printer ${args.host}:${port} timed out` });
        });
        socket.on('error', (err) => {
            resolve({ ok: false, error: err.message });
        });
    });
});
ipcMain.handle('rasava:save-text-file', async (_event, args) => {
    if (!mainWindow || mainWindow.isDestroyed())
        return { saved: false };
    const res = await dialog.showSaveDialog(mainWindow, {
        defaultPath: args.defaultName,
        filters: args.filters ?? [{ name: 'CSV Files', extensions: ['csv'] }],
    });
    if (res.canceled || !res.filePath) {
        return { saved: false };
    }
    await fs.promises.writeFile(res.filePath, args.content, 'utf8');
    return { saved: true, filePath: res.filePath };
});
const singleInstanceLock = app.requestSingleInstanceLock();
if (!singleInstanceLock) {
    app.quit();
}
else {
    app.on('second-instance', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized())
                mainWindow.restore();
            mainWindow.focus();
        }
    });
    app.whenReady().then(() => {
        installAppMenu();
        startMdnsBrowser();
        void refreshLoopbackHubs().then(() => broadcastHubs());
        createWindow();
        app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) {
                createWindow();
            }
        });
    });
}
app.on('window-all-closed', () => {
    if (powerSaveBlockerId !== null && powerSaveBlocker.isStarted(powerSaveBlockerId)) {
        powerSaveBlocker.stop(powerSaveBlockerId);
        powerSaveBlockerId = null;
    }
    if (bonjourRequeryTimer) {
        clearInterval(bonjourRequeryTimer);
        bonjourRequeryTimer = null;
    }
    if (bonjourBrowser)
        bonjourBrowser.stop();
    if (bonjourInstance)
        bonjourInstance.destroy();
    if (process.platform !== 'darwin') {
        app.quit();
    }
});
