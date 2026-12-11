// ==========================================
// ARCHIVO NUEVO: electron/azure-key-window.cjs
// Ventana propia para configurar la clave de Azure (igual que la de Gemini).
// ==========================================
const path = require("node:path");
const { BrowserWindow, ipcMain, shell } = require("electron");

let keyWindow = null;

// azure: { status(), save(key, region), clear(), signupUrl }
function registerAzureKeyWindow({ getMainWindow, isMainWindowSender, azure }) {
  const isKeyWindowSender = (event) => !!keyWindow
    && !keyWindow.isDestroyed()
    && event.sender === keyWindow.webContents;

  const notifyMainWindow = () => {
    const main = getMainWindow();
    if (main && !main.isDestroyed() && !main.webContents.isDestroyed()) {
      main.webContents.send("desktop:azure-status-changed", azure.status());
    }
  };

  ipcMain.on("desktop:azure-open-key-window", (event) => {
    if (!isMainWindowSender(event)) return;
    if (keyWindow && !keyWindow.isDestroyed()) {
      keyWindow.show();
      keyWindow.focus();
      return;
    }
    const main = getMainWindow();
    keyWindow = new BrowserWindow({
      width: 460,
      height: 470,
      resizable: false,
      minimizable: false,
      maximizable: false,
      alwaysOnTop: true,
      parent: main && !main.isDestroyed() ? main : undefined,
      title: "SeeLens · Clave de Azure",
      backgroundColor: "#18181b",
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "azure-key-preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    keyWindow.setMenu(null);
    keyWindow.once("ready-to-show", () => keyWindow?.show());
    keyWindow.on("closed", () => { keyWindow = null; });
    void keyWindow.loadFile(path.join(__dirname, "azure-key.html"));
  });

  ipcMain.handle("azure-key:status", (event) => {
    if (!isKeyWindowSender(event)) throw new Error("Solicitud no autorizada.");
    return azure.status();
  });
  ipcMain.handle("azure-key:save", async (event, key, region) => {
    if (!isKeyWindowSender(event)) throw new Error("Solicitud no autorizada.");
    const result = await azure.save(key, region);
    if (result.ok) notifyMainWindow();
    return result;
  });
  ipcMain.handle("azure-key:clear", (event) => {
    if (!isKeyWindowSender(event)) throw new Error("Solicitud no autorizada.");
    azure.clear();
    notifyMainWindow();
  });
  ipcMain.on("azure-key:signup", (event) => {
    if (!isKeyWindowSender(event)) return;
    void shell.openExternal(azure.signupUrl);
  });
  ipcMain.on("azure-key:close", (event) => {
    if (!isKeyWindowSender(event)) return;
    keyWindow?.close();
  });
}

module.exports = { registerAzureKeyWindow };
