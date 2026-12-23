import { contextBridge, ipcRenderer } from 'electron';
import { API_METHODS, type Bridge } from '../shared/api.ts';

const calls = Object.fromEntries(API_METHODS.map((name) => [name, (...args: unknown[]) => ipcRenderer.invoke(name, ...args)]));

contextBridge.exposeInMainWorld('moodleBot', {
  ...calls,
  onSnapshot: (listener) => void ipcRenderer.on('snapshot-changed', (_event, snapshot) => listener(snapshot)),
  onHistory: (listener) => void ipcRenderer.on('history-changed', (_event, entries) => listener(entries)),
} as Bridge);
