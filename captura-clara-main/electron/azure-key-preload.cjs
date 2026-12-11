// ==========================================
// ARCHIVO NUEVO: electron/azure-key-preload.cjs
// ==========================================
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("azureKeyBridge", {
  status: () => ipcRenderer.invoke("azure-key:status"),
  save: (key, region) => ipcRenderer.invoke("azure-key:save", key, region),
  clear: () => ipcRenderer.invoke("azure-key:clear"),
  signup: () => ipcRenderer.send("azure-key:signup"),
  close: () => ipcRenderer.send("azure-key:close"),
});
