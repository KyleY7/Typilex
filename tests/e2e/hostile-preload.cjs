/* eslint-disable @typescript-eslint/no-require-imports */
// Used only by the adversarial e2e window. The production preload never exposes invoke.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('attack', {
  invoke: async (channel, ...args) => {
    try {
      return { resolved: true, value: await ipcRenderer.invoke(channel, ...args) };
    } catch (error) {
      return { resolved: false, error: String(error) };
    }
  },
});
