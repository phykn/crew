import { contextBridge, ipcRenderer } from 'electron';

// What the main process tells the window: the app's feeds, the menu's commands, and the question before a quit
export type Channel = 'changed' | 'stream' | 'activity' | 'navigate' | 'notify' | 'command' | 'quit';

// The window gets exactly two doors into the main process: calls, and the feeds it may listen to
contextBridge.exposeInMainWorld('crew', {
  call: (name: string, args?: unknown) => ipcRenderer.invoke('call', name, args),
  on: (channel: Channel, fn: (payload: unknown) => void) => {
    const listener = (_e: unknown, payload: unknown) => fn(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
});
