import fs from 'node:fs';
import path from 'node:path';
import type { SavedState } from './state.ts';

/** Writes next to the file and renames, so a crash never leaves half a file. */
export function writeFileSafely(filePath: string, contents: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp`;
  fs.writeFileSync(temporary, contents);
  fs.renameSync(temporary, filePath);
}

export function readMessageLog(filePath: string): SavedState | null {
  return fs.existsSync(filePath) ? (JSON.parse(fs.readFileSync(filePath, 'utf8')) as SavedState) : null;
}
