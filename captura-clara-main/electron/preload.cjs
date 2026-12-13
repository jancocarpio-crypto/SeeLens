// ARCHIVO: electron/preload.cjs  (versión con Gemini)
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopBridge", {
  isDesktop: true,
  startLiveCapture: () => ipcRenderer.invoke("desktop:start-live-capture"),
  canCaptureBehindWindow: () => ipcRenderer.invoke("desktop:can-capture-behind-window"),
  saveJpg: (dataUrl, defaultFileName) =>
    ipcRenderer.invoke("desktop:save-jpg", dataUrl, defaultFileName),
  setWindowResizable: (resizable) => ipcRenderer.send("desktop:set-window-resizable", resizable),
  
  onLiveFrame: (callback) => {
    const listener = (_event, frame) => callback(new Uint8Array(frame));
    ipcRenderer.on("desktop:live-frame", listener);
    return () => ipcRenderer.removeListener("desktop:live-frame", listener);
  },
  onWindowInteraction: (callback) => {
    const listener = (_event, moving) => callback(moving === true);
    ipcRenderer.on("desktop:window-interaction", listener);
    return () => ipcRenderer.removeListener("desktop:window-interaction", listener);
  },
  ocrImage: (dataUrl) => ipcRenderer.invoke("ocr-image", dataUrl),
  translateLines: (lines, sourceLanguage, mode) =>
    ipcRenderer.invoke("desktop:translate-lines", lines, sourceLanguage, mode),
  setTranslationMode: (mode) => ipcRenderer.send("desktop:set-translation-mode", mode),
  setWindowShape: (rects) => ipcRenderer.send("desktop:set-window-shape", rects),
  listOfflinePacks: () => ipcRenderer.invoke("desktop:offline-list-packs"),
  downloadOfflinePack: (packId) => ipcRenderer.invoke("desktop:offline-download-pack", packId),
  deleteOfflinePack: (packId) => ipcRenderer.invoke("desktop:offline-delete-pack", packId),
  onOfflineDownloadProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("desktop:offline-download-progress", listener);
    return () => ipcRenderer.removeListener("desktop:offline-download-progress", listener);
  },
  minimize: () => ipcRenderer.send("desktop:minimize"),
  azureStatus: () => ipcRenderer.invoke("desktop:azure-status"),
  azureSave: (key, region) => ipcRenderer.invoke("desktop:azure-save", key, region),
  azureClear: () => ipcRenderer.invoke("desktop:azure-clear"),
  azureSignup: () => ipcRenderer.send("desktop:azure-signup"),
  azureOpenKeyWindow: () => ipcRenderer.send("desktop:azure-open-key-window"),
  onAzureStatusChanged: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("desktop:azure-status-changed", listener);
    return () => ipcRenderer.removeListener("desktop:azure-status-changed", listener);
  },
  setMangaLanguage: (language) => ipcRenderer.send("desktop:set-manga-language", language),
  setTranslationLanguages: (source, target) => ipcRenderer.send("desktop:set-translation-languages", source, target),
  getOcrLanguages: () => ipcRenderer.invoke("desktop:ocr-languages"),
  installOcrLanguage: (code) => ipcRenderer.invoke("desktop:install-ocr-language", code),
  openLanguageSettings: () => ipcRenderer.send("desktop:open-language-settings"),

  // Motor Gemini del Modo Manga
  mangaGeminiTranslate: (dataUrl, options) => ipcRenderer.invoke("desktop:manga-gemini", dataUrl, options),
  geminiStatus: () => ipcRenderer.invoke("desktop:gemini-status"),
  geminiSave: (key) => ipcRenderer.invoke("desktop:gemini-save", key),
  geminiSaveFromClipboard: () => ipcRenderer.invoke("desktop:gemini-save-clipboard"),
  geminiClear: () => ipcRenderer.invoke("desktop:gemini-clear"),
  geminiSignup: () => ipcRenderer.send("desktop:gemini-signup"),
  geminiOpenKeyWindow: () => ipcRenderer.send("desktop:gemini-open-key-window"),
  onGeminiStatusChanged: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("desktop:gemini-status-changed", listener);
    return () => ipcRenderer.removeListener("desktop:gemini-status-changed", listener);
  },
  close: () => ipcRenderer.send("desktop:close"),
  setTranslationEnabled: (enabled) => ipcRenderer.send("desktop:set-translation-enabled", enabled),
  setTranslationPanelBounds: (bounds) => ipcRenderer.send("desktop:set-translation-panel-bounds", bounds),
  startRecordingSave: (fileName, extension) =>
    ipcRenderer.invoke("desktop:recording-save-start", fileName, extension),
  writeRecordingChunk: (id, chunk) =>
    ipcRenderer.invoke("desktop:recording-save-chunk", id, chunk),
  finishRecordingSave: (id) =>
    ipcRenderer.invoke("desktop:recording-save-finish", id),
  abortRecordingSave: (id) =>
    ipcRenderer.invoke("desktop:recording-save-abort", id),
    getInstallStamp: () => {
    try {
      return String(Math.floor(require("fs").statSync(process.execPath).mtimeMs));
    } catch {
      return "default";
    }
  },

});
