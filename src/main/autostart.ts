import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export const HIDDEN_FLAG = '--hidden';

export function setAutostart(enabled: boolean): void {
  if (!app.isPackaged) return;
  if (process.platform === 'linux') {
    const entry = path.join(app.getPath('appData'), 'autostart', 'moodlebot.desktop');
    if (!enabled) return fs.rmSync(entry, { force: true });
    const program = process.env.APPIMAGE ?? process.execPath;
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, `[Desktop Entry]\nType=Application\nName=MoodleBot\nExec="${program}" ${HIDDEN_FLAG}\n`);
    return;
  }
  // The portable app runs from a temporary folder, so the file the user downloaded has to be registered instead.
  app.setLoginItemSettings({ openAtLogin: enabled, path: process.env.PORTABLE_EXECUTABLE_FILE ?? process.execPath, args: [HIDDEN_FLAG] });
}
