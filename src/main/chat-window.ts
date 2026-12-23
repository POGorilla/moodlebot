import { BrowserWindow, shell } from 'electron';
import { moodleSession } from './login.ts';

let chatWindow: BrowserWindow | null = null;

export function openChatWindow(url: string, title: string): void {
  if (chatWindow) {
    chatWindow.show();
    return;
  }
  const opened = new BrowserWindow({
    width: 760,
    height: 800,
    title,
    autoHideMenuBar: true,
    webPreferences: { session: moodleSession(), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  chatWindow = opened;
  opened.on('page-title-updated', (event) => event.preventDefault());
  opened.on('closed', () => (chatWindow = null));
  opened.webContents.setWindowOpenHandler(({ url: link }) => {
    if (/^https?:/.test(link)) void shell.openExternal(link);
    return { action: 'deny' };
  });
  // A failed load shows Chromium's own error page.
  opened.loadURL(url).catch(() => {});
}

/** Moodle's page waits from 10 seconds up to 5 minutes before it looks for new messages, so it is reloaded instead. */
export async function refreshChatWindow(): Promise<void> {
  if (!chatWindow || !new URL(chatWindow.webContents.getURL()).pathname.endsWith('/message/index.php')) return;
  const { webContents } = chatWindow;
  const hasDraft: unknown = await webContents.executeJavaScript(
    `[...document.querySelectorAll('[data-region="send-message-txt"]')].some((field) => field.value.trim())`,
  );
  if (!hasDraft && !webContents.isDestroyed()) webContents.reload();
}

export function closeChatWindow(): void {
  chatWindow?.destroy();
}
