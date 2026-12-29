import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('rsl', {
  call: (method: string, ...args: unknown[]) => ipcRenderer.invoke('rsl', method, ...args),
  onChange: (fn: () => void) => {
    const listener = () => fn();
    ipcRenderer.on('rsl:changed', listener);
    return () => ipcRenderer.removeListener('rsl:changed', listener);
  },
});
