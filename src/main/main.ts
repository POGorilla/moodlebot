import { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, Notification, shell, Tray } from 'electron';
import path from 'node:path';
import { API_METHODS, type Snapshot, type WindowAction } from '../shared/api.ts';
import { TEXTS } from '../shared/texts.ts';
import { HIDDEN_FLAG } from './autostart.ts';
import { Controller } from './controller.ts';

const isMac = process.platform === 'darwin';
const asset = (name: string) => path.join(__dirname, 'assets', name);

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let controller: Controller;
let quitting = false;
let explainedTray = false;

function createWindow(show: boolean): void {
  const window = new BrowserWindow({
    width: 1120,
    height: 740,
    minWidth: 800,
    minHeight: 560,
    show: false,
    frame: isMac,
    titleBarStyle: isMac ? 'hidden' : 'default',
    trafficLightPosition: { x: 16, y: 17 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1c1f' : '#e4e8ee',
    icon: asset('icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  mainWindow = window;
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event) => {
    event.preventDefault();
    if (/^(https?|mailto):/.test(event.url)) void shell.openExternal(event.url);
  });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  window.on('maximize', refresh);
  window.on('unmaximize', refresh);
  if (show) window.once('ready-to-show', () => window.show());
  window.on('close', (event) => {
    if (quitting || !controller.settings.closeToTray) return;
    event.preventDefault();
    window.hide();
    if (explainedTray || !Notification.isSupported()) return;
    explainedTray = true;
    new Notification({ title: 'MoodleBot', body: TEXTS[controller.settings.language].ui.trayStillRunning, icon: asset('icon.png') }).show();
  });
  window.on('closed', () => (mainWindow = null));
  void window.loadFile(path.join(__dirname, 'index.html'));
}

function showWindow(): void {
  if (!mainWindow) return createWindow(true);
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function describeStatus(snapshot: Omit<Snapshot, 'maximised'>): string {
  const { ui } = TEXTS[snapshot.settings.language];
  if (snapshot.problem?.kind === 'offline') return ui.offlineTitle;
  if (snapshot.problem?.kind === 'login-expired') return ui.expiredTitle;
  return {
    stopped: ui.stoppedTitle,
    connecting: ui.connectingTitle,
    listening: ui.listeningTitle,
    thinking: ui.thinkingTitle,
    error: ui.errorTitle,
  }[snapshot.status];
}

function refreshTray(snapshot: Omit<Snapshot, 'maximised'>): void {
  if (!tray) return;
  const { ui } = TEXTS[snapshot.settings.language];
  const picture = { stopped: 'paused', error: 'error', connecting: 'running', listening: 'running', thinking: 'running' }[snapshot.status];
  tray.setImage(nativeImage.createFromPath(asset(`tray-${picture}.png`)));
  tray.setToolTip(`MoodleBot: ${describeStatus(snapshot)}`);
  const running = ['connecting', 'listening', 'thinking'].includes(snapshot.status);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: describeStatus(snapshot), enabled: false },
      { type: 'separator' },
      {
        label: running ? ui.pause : ui.start,
        enabled: snapshot.settings.setupDone,
        click: () => void (running ? controller.pause() : controller.start()),
      },
      { label: ui.trayOpen, click: showWindow },
      { type: 'separator' },
      { label: ui.trayQuit, click: () => app.quit() },
    ]),
  );
}

function refresh(): void {
  const snapshot = controller.current();
  nativeTheme.themeSource = snapshot.settings.theme;
  refreshTray(snapshot);
  mainWindow?.webContents.send('snapshot-changed', { ...snapshot, maximised: mainWindow.isMaximized() });
}

async function windowAction(action: WindowAction): Promise<void> {
  if (action === 'minimise') mainWindow?.minimize();
  else if (action === 'close') mainWindow?.close();
  else if (mainWindow?.isMaximized()) mainWindow.unmaximize();
  else mainWindow?.maximize();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('activate', showWindow);
  app.on('before-quit', () => {
    quitting = true;
    controller?.quit();
  });
  app.on('window-all-closed', () => {
    if (!isMac) app.quit();
  });

  void app.whenReady().then(async () => {
    app.setAppUserModelId('ro.moodlebot.app');
    // The default menu would add shortcuts such as reload; the Mac needs it for copy and paste.
    if (!isMac) Menu.setApplicationMenu(null);
    controller = new Controller(
      refresh,
      (entries) => mainWindow?.webContents.send('history-changed', entries),
      () => mainWindow,
    );
    for (const name of API_METHODS) {
      ipcMain.handle(name, (event, ...args: unknown[]) => {
        if (event.senderFrame !== mainWindow?.webContents.mainFrame) throw new Error('Refused a call from an unknown page');
        const handle = (name === 'windowAction' ? windowAction : controller[name].bind(controller)) as (...given: unknown[]) => unknown;
        return handle(...args);
      });
    }
    nativeTheme.themeSource = controller.settings.theme;
    tray = new Tray(nativeImage.createFromPath(asset('tray-paused.png')));
    tray.on('click', showWindow);
    createWindow(!process.argv.includes(HIDDEN_FLAG));
    refresh();
    await controller.resume();
  });
}
