// ==========================================
// ARCHIVO NUEVO: electron/gemini-key-preload.cjs
// ==========================================
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("geminiKeyBridge", {
  status: () => ipcRenderer.invoke("gemini-key:status"),
  save: (key) => ipcRenderer.invoke("gemini-key:save", key),
  clear: () => ipcRenderer.invoke("gemini-key:clear"),
  signup: () => ipcRenderer.send("gemini-key:signup"),
  close: () => ipcRenderer.send("gemini-key:close"),
});
