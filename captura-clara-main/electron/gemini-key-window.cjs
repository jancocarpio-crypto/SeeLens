// ==========================================
// ARCHIVO NUEVO: electron/gemini-key-window.cjs
// Ventana propia (fuera de la ventana principal) para configurar la clave de Gemini.
// Es una ventana normal: sin captura en vivo, sin forma recortada y del tamaño que necesita.
// ==========================================
const path = require("node:path");
const { BrowserWindow, ipcMain, shell } = require("electron");

let keyWindow = null;

function registerGeminiKeyWindow({ getMainWindow, isMainWindowSender, geminiManga }) {
  const isKeyWindowSender = (event) => !!keyWindow
    && !keyWindow.isDestroyed()
    && event.sender === keyWindow.webContents;

  const notifyMainWindow = () => {
    const main = getMainWindow();
    if (main && !main.isDestroyed() && !main.webContents.isDestroyed()) {
      main.webContents.send("desktop:gemini-status-changed", geminiManga.status());
    }
  };

  // La ventana principal pide abrir la ventana de la clave.
  ipcMain.on("desktop:gemini-open-key-window", (event) => {
    if (!isMainWindowSender(event)) return;
    if (keyWindow && !keyWindow.isDestroyed()) {
      keyWindow.show();
      keyWindow.focus();
      return;
    }
    const main = getMainWindow();
    keyWindow = new BrowserWindow({
      width: 460,
      height: 400,
      resizable: false,
      minimizable: false,
      maximizable: false,
      alwaysOnTop: true,
      parent: main && !main.isDestroyed() ? main : undefined,
      title: "SeeLens · Clave de Gemini",
      backgroundColor: "#18181b",
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "gemini-key-preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    keyWindow.setMenu(null);
    keyWindow.once("ready-to-show", () => keyWindow?.show());
    keyWindow.on("closed", () => { keyWindow = null; });
    void keyWindow.loadFile(path.join(__dirname, "gemini-key.html"));
  });

  // Peticiones que llegan desde la ventana de la clave.
  ipcMain.handle("gemini-key:status", (event) => {
    if (!isKeyWindowSender(event)) throw new Error("Solicitud no autorizada.");
    return geminiManga.status();
  });
  ipcMain.handle("gemini-key:save", async (event, key) => {
    if (!isKeyWindowSender(event)) throw new Error("Solicitud no autorizada.");
    const result = await geminiManga.saveKey(key);
    if (result.ok) notifyMainWindow();
    return result;
  });
  ipcMain.handle("gemini-key:clear", (event) => {
    if (!isKeyWindowSender(event)) throw new Error("Solicitud no autorizada.");
    geminiManga.clearKey();
    notifyMainWindow();
  });
  ipcMain.on("gemini-key:signup", (event) => {
    if (!isKeyWindowSender(event)) return;
    void shell.openExternal(geminiManga.GEMINI_SIGNUP_URL);
  });
  ipcMain.on("gemini-key:close", (event) => {
    if (!isKeyWindowSender(event)) return;
    keyWindow?.close();
  });
}

module.exports = { registerGeminiKeyWindow };
