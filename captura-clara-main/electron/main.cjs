const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { execFile } = require("node:child_process");
const { app, BrowserWindow, desktopCapturer, dialog, ipcMain, net, safeStorage, screen, session, shell } = require("electron");
const geminiManga = require("./gemini-manga.cjs");
const { registerGeminiKeyWindow } = require("./gemini-key-window.cjs");
const { registerAzureKeyWindow } = require("./azure-key-window.cjs");

let mainWindow;
let translationEnabled = true;

// ===== Inicio: Detector de scroll para apagar traducción =====
let wheelHookProcess = null;

function startGlobalWheelListener(win) {
  if (process.platform !== "win32" || wheelHookProcess || !win || win.isDestroyed()) return;

  const psScript = `
$code = @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public class MouseWheelHook {
    private const int WH_MOUSE_LL = 14;
    private const int WM_MOUSEWHEEL = 0x020A;
    private const int WM_MOUSEHWHEEL = 0x020E;
    private static LowLevelMouseProc _proc = HookCallback;
    private static IntPtr _hookID = IntPtr.Zero;

    public static void Start() {
        _hookID = SetHook(_proc);
        Application.Run();
        UnhookWindowsHookEx(_hookID);
    }

    private static IntPtr SetHook(LowLevelMouseProc proc) {
        using (Process curProcess = Process.GetCurrentProcess())
        using (ProcessModule curModule = curProcess.MainModule) {
            return SetWindowsHookEx(WH_MOUSE_LL, proc, GetModuleHandle(curModule.ModuleName), 0);
        }
    }

    private delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);

    private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
        if (nCode >= 0 && (wParam == (IntPtr)WM_MOUSEWHEEL || wParam == (IntPtr)WM_MOUSEHWHEEL)) {
            Console.WriteLine("WHEEL");
            Console.Out.Flush();
        }
        return CallNextHookEx(_hookID, nCode, wParam, lParam);
    }

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelMouseProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr GetModuleHandle(string lpModuleName);
}
"@
Add-Type -TypeDefinition $code -ReferencedAssemblies System.Windows.Forms
[MouseWheelHook]::Start()
`;

  wheelHookProcess = execFile(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-Command", psScript],
    { windowsHide: true }
  );

  wheelHookProcess.stdout?.on("data", (chunk) => {
    if (String(chunk).includes("WHEEL") && translationEnabled && win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send("desktop:window-interaction", true);
    }
  });

  wheelHookProcess.on("exit", () => {
    wheelHookProcess = null;
  });
}

function stopGlobalWheelListener() {
  if (wheelHookProcess) {
    wheelHookProcess.kill();
    wheelHookProcess = null;
  }
}
// ===== Fin: Detector de scroll =====


let translationPanelBounds;
let translationMode = "auto";
let mangaLanguage = null;
// ===== Idiomas de la traducción normal (el modo manga siempre traduce a español) =====

let translationSourceLanguage = "en"; // el origen SIEMPRE está definido
let translationTargetLanguage = "es";

function currentTargetLanguage() {
  return mangaLanguage ? "es" : translationTargetLanguage;
}
function currentSourceLanguage() {
  return mangaLanguage || translationSourceLanguage;
}
// El chino cambia de código según el motor; el resto de idiomas se usa tal cual.
function engineTargetCode(engine, code) {
  if (code === "zh") return engine === "azure" ? "zh-Hans" : "zh-CN";
  return code;
}

// Las traducciones al español conservan la clave antigua (no se pierde la caché).
function translationCacheKey(line) {
  const target = currentTargetLanguage();
  return target === "es" ? line : `${target}::${line}`;
}
let googleTranslateCooldownUntil = 0;
let offlineCacheDir;
const googleTranslateCooldownMs = 2 * 60 * 1000;
let transformersPromise;
const offlinePipelines = new Map();
const offlineDownloads = new Map();
const successfulOfflineModels = new Set();
const offlineLanguagePacks = {
  "en-es": { name: "Inglés → Español", modelId: "Xenova/opus-mt-en-es", size: "~65 MB", sourceLanguage: "en", targetLanguage: "es" },
  "es-en": { name: "Español → Inglés", modelId: "Xenova/opus-mt-es-en", size: "~65 MB", sourceLanguage: "es", targetLanguage: "en" },
  "pt-es": { name: "Portugués → Español", modelId: "Xenova/opus-mt-roa-es", size: "~70 MB", sourceLanguage: "pt", targetLanguage: "es" },
  "fr-es": { name: "Francés → Español", modelId: "Xenova/opus-mt-fr-es", size: "~65 MB", sourceLanguage: "fr", targetLanguage: "es" },
  "ja-es": { name: "Japonés → Español", modelId: "Xenova/opus-mt-ja-es", size: "~75 MB", sourceLanguage: "ja", targetLanguage: "es" },
};
const recordingSaves = new Map();
const windowsBuild = Number(os.release().split(".")[2]);
let liveCaptureTimer;
let liveCaptureGeneration = 0;
let liveCaptureActive = false;

function isMainWindowContents(contents) {
  const win = mainWindow;
  return !!contents && !!win && !win.isDestroyed() && !contents.isDestroyed() && contents === win.webContents;
}

function isMainWindowSender(event) {
  return isMainWindowContents(event.sender);
}

async function requestGoogleTranslation(text) {
  const source = currentSourceLanguage();
  const target = currentTargetLanguage();
  const url = new URL("https://translate.googleapis.com/translate_a/single");
  url.searchParams.set("client", "gtx");
  url.searchParams.set("sl", source === "zh" ? "zh-CN" : source);
  url.searchParams.set("tl", engineTargetCode("google", target));
  url.searchParams.set("dt", "t");
  url.searchParams.set("q", text);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    let response;
    try {
      response = await net.fetch(url.href, { signal: controller.signal });
    } catch (error) {
      error.offlineFallback = true;
      throw error;
    }
    if (!response.ok) {
      const error = new Error(`Google Translate respondió con HTTP ${response.status}.`);
      error.status = response.status;
      throw error;
    }
    const payload = await response.json();
    if (!Array.isArray(payload) || !Array.isArray(payload[0])) {
      throw new Error("Google Translate devolvió una respuesta no válida.");
    }
    const translatedText = payload[0]
      .map((segment) => Array.isArray(segment) && typeof segment[0] === "string" ? segment[0] : "")
      .join("")
      .trim();
    if (!translatedText) throw new Error("Google Translate no devolvió una traducción.");
    const sourceLanguage = typeof payload[2] === "string"
      ? payload[2].toLowerCase().split("-")[0]
      : "und";
    return { translatedText, sourceLanguage, targetLanguage: target };
  } catch (error) {
    if (controller.signal.aborted) {
      const timeoutError = new Error("La solicitud a Google Translate superó el tiempo de espera.");
      timeoutError.offlineFallback = true;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
async function requestGoogleTranslationBatchRaw(lines) {
  if (lines.length === 1) return [await requestGoogleTranslation(lines[0])];
  const result = await requestGoogleTranslation(lines.join("\n"));
  const parts = result.translatedText.split(/\r?\n/).map((part) => part.trim());
  if (parts.length !== lines.length || parts.some((part) => !part)) return null;
  return parts.map((translatedText) => ({
    translatedText,
    sourceLanguage: result.sourceLanguage,
    targetLanguage: result.targetLanguage,
  }));
}
const translationDiskCacheLimit = 5000;
let translationDiskCache;
let translationDiskCacheTimer;

function translationCacheFile() {
  return path.join(app.getPath("userData"), "translation-cache.json");
}

function loadTranslationDiskCache() {
  if (translationDiskCache) return translationDiskCache;
  translationDiskCache = new Map();
  try {
    const entries = JSON.parse(fs.readFileSync(translationCacheFile(), "utf8"));
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1]?.translatedText === "string") {
          translationDiskCache.set(entry[0], entry[1]);
        }
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("No se pudo leer la caché de traducciones:", error.message);
  }
  return translationDiskCache;
}

// Por privacidad no se guardan líneas largas, con correos o con números largos.
function isCacheableLine(text) {
  return text.length <= 120 && !/@/.test(text) && !/\d{5,}/.test(text);
}

function saveTranslationDiskCacheSoon() {
  clearTimeout(translationDiskCacheTimer);
  translationDiskCacheTimer = setTimeout(() => {
    const entries = [...loadTranslationDiskCache()];
    fs.promises.writeFile(translationCacheFile(), JSON.stringify(entries), "utf8")
      .catch((error) => console.warn("No se pudo guardar la caché de traducciones:", error.message));
  }, 2000);
}

async function requestGoogleTranslationBatch(lines) {
  const cache = loadTranslationDiskCache();
  const results = lines.map((line) => cache.get(translationCacheKey(line)) ?? null);
  const missing = results.flatMap((result, index) => (result ? [] : [index]));
  if (missing.length === 0) return results;
  const fresh = await requestGoogleTranslationBatchRaw(missing.map((index) => lines[index]));
  if (!fresh) return null;
  missing.forEach((originalIndex, position) => {
    const line = lines[originalIndex];
    results[originalIndex] = fresh[position];
    if (isCacheableLine(line)) {
      const key = translationCacheKey(line);
      cache.delete(key);
      cache.set(key, {
        translatedText: fresh[position].translatedText,
        sourceLanguage: fresh[position].sourceLanguage,
        targetLanguage: fresh[position].targetLanguage,
      });
    }
  });
  while (cache.size > translationDiskCacheLimit) cache.delete(cache.keys().next().value);
  saveTranslationDiskCacheSoon();
  return results;
}
function offlineModelCacheRoots(modelId) {
  if (!offlineCacheDir || !Object.values(offlineLanguagePacks).some((pack) => pack.modelId === modelId)) {
    throw new Error("Paquete de idioma no válido.");
  }
  return [
    path.join(offlineCacheDir, modelId),
    path.join(offlineCacheDir, `models--${modelId.replace(/\//g, "--")}`),
  ];
}

function cleanOfflineTranslation(text) {
  return Buffer.from(text, "utf8")
    .toString("utf8")
    .normalize("NFC")
    .replace(/\uFFFD/gu, "")
    .replace(/\u00E2\s*\u20AC(?:[\u0080-\u00BF\u2018-\u201D\u2122\u0153\u017E\u0178])?/gu, " ")
    .replace(/(\S)(?:\s*\1){4,}/gu, "$1$1$1$1")
    .replace(/(.)\1{4,}/gu, "$1$1$1$1")
    .replace(/\s+/gu, " ")
    .trim();
}

function isModelDownloaded(modelId) {
  if (successfulOfflineModels.has(modelId)) return true;
  const [directModelPath, hubModelPath] = offlineModelCacheRoots(modelId);
  let hasLargeOnnx = false;
  let hasModelConfig = false;

  const inspectDirectory = (directory) => {
    if (hasLargeOnnx && hasModelConfig) return;
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (hasLargeOnnx && hasModelConfig) return;
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        inspectDirectory(entryPath);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        const name = entry.name.toLowerCase();
        let stats;
        try {
          stats = fs.statSync(entryPath);
        } catch (error) {
          if (error.code === "ENOENT") continue;
          throw error;
        }
        if (!stats.isFile()) continue;
        if (name.endsWith(".onnx") && stats.size > 1024 * 1024) {
          hasLargeOnnx = true;
        } else if (name === "config.json" || name === "tokenizer.json") {
          hasModelConfig = true;
        }
      }
    }
  };

  inspectDirectory(directModelPath);
  inspectDirectory(hubModelPath);
  return hasLargeOnnx && hasModelConfig;
}

async function getTransformers() {
  transformersPromise ||= (async () => {
    const transformers = await import("@huggingface/transformers");
    transformers.env.cacheDir = offlineCacheDir;
    return transformers;
  })();
  return transformersPromise;
}

function setFullWindowShape(win) {
  if (!win || win.isDestroyed() || process.platform === "darwin") return;
  const { width, height } = win.getBounds();
  win.setShape([{ x: 0, y: 0, width, height }]);
}

function sendOfflineProgress(event, packId, progress) {
  if (!event.sender.isDestroyed()) {
    event.sender.send("desktop:offline-download-progress", { packId, progress });
  }
}

async function loadOfflinePipeline(packId, options = {}) {
  if (offlinePipelines.has(packId)) return offlinePipelines.get(packId);
  const pack = offlineLanguagePacks[packId];
  if (!pack) throw new Error("Paquete de idioma no válido.");
  const { pipeline } = await getTransformers();
  const translationPipeline = await pipeline("translation", pack.modelId, {
    ...options,
    session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
  });
  offlinePipelines.set(packId, translationPipeline);
  return translationPipeline;
}

async function translateOffline(text, sourceLanguage) {
  const rawLang = String(sourceLanguage || "").toLowerCase().split("-")[0]; const normalizedLanguage = (!rawLang || rawLang === "und" || rawLang === "auto") ? "en" : rawLang;
  const target = currentTargetLanguage();
  const selectedEntry = Object.entries(offlineLanguagePacks)
    .find(([, pack]) => pack.sourceLanguage === normalizedLanguage && pack.targetLanguage === target);
  const selectedPackId = selectedEntry?.[0];
  if (!selectedPackId) {
    throw new Error(`No hay un paquete Offline para ${normalizedLanguage} → ${target}.`);
  }
  if (!isModelDownloaded(offlineLanguagePacks[selectedPackId].modelId)) {
    throw new Error(`El paquete ${offlineLanguagePacks[selectedPackId].name} no está descargado.`);
  }
  const translator = await loadOfflinePipeline(selectedPackId, { local_files_only: true });
  const output = await translator(text, {
    repetition_penalty: 1.3,
    max_new_tokens: Math.max(24, Math.min(256, Math.ceil(text.length / 2))),
  });
  const result = Array.isArray(output) ? output[0] : undefined;
  if (!result || typeof result.translation_text !== "string") {
    throw new Error("El modelo Offline no devolvió una traducción válida.");
  }
  const translatedText = cleanOfflineTranslation(result.translation_text);
  if (!translatedText) throw new Error("El modelo Offline no devolvió una traducción válida.");
  return {
    translatedText,
    sourceLanguage: offlineLanguagePacks[selectedPackId].sourceLanguage,
    targetLanguage: offlineLanguagePacks[selectedPackId].targetLanguage,
  };
}

function getRecordingSave(event, id) {
  const save = recordingSaves.get(id);
  if (!isMainWindowSender(event) || !save || save.sender !== event.sender) {
    throw new Error("La sesión de guardado de la grabación no es válida.");
  }
  return save;
}

function getCaptureArea(win = mainWindow) {
  if (!win || win.isDestroyed()) {
    return { x: 0.1, y: 0.1, width: 0.8, height: 0.8 };
  }

  const bounds = win.getBounds();
  const areaDisplay = screen.getDisplayMatching(bounds);
  const displayBounds = areaDisplay.bounds;
  const border = 6;
  const toolbarHeight = 48;
  const captureBounds = {
    x: bounds.x + border,
    y: bounds.y + toolbarHeight,
    width: Math.max(1, bounds.width - border * 2),
    height: Math.max(1, bounds.height - toolbarHeight - border),
  };
  if (translationEnabled && translationPanelBounds) {
    captureBounds.height = Math.max(
      1,
      Math.min(captureBounds.height, translationPanelBounds.y - toolbarHeight),
    );
  }
  const left = Math.max(captureBounds.x, displayBounds.x);
  const top = Math.max(captureBounds.y, displayBounds.y);
  const right = Math.min(captureBounds.x + captureBounds.width, displayBounds.x + displayBounds.width);
  const bottom = Math.min(captureBounds.y + captureBounds.height, displayBounds.y + displayBounds.height);

  if (right <= left || bottom <= top) {
    return { x: 0, y: 0, width: 0.03, height: 0.03 };
  }

  return {
    x: (left - displayBounds.x) / displayBounds.width,
    y: (top - displayBounds.y) / displayBounds.height,
    width: (right - left) / displayBounds.width,
    height: (bottom - top) / displayBounds.height,
  };
}

function canCaptureBehindWindow(win = mainWindow) {
  return process.platform === "win32"
    && windowsBuild >= 19041
    && !!win
    && !win.isDestroyed()
    && typeof win.setContentProtection === "function";
}

function stopLiveCapture() {
  liveCaptureActive = false;
  liveCaptureGeneration += 1;
  if (liveCaptureTimer) clearTimeout(liveCaptureTimer);
  liveCaptureTimer = undefined;
}

function startLiveCapture(win) {
  if (!canCaptureBehindWindow(win)) return false;
  if (liveCaptureActive) return true;

  liveCaptureActive = true;
  const generation = ++liveCaptureGeneration;
  let lastError = "";
  let frameInFlight = false;
  win.setContentProtection(true);

  const captureFrame = async () => {
    if (
      !liveCaptureActive
      || generation !== liveCaptureGeneration
      || frameInFlight
      || win.isDestroyed()
      || win.webContents.isDestroyed()
    ) return;

    const startedAt = Date.now();
    frameInFlight = true;
    try {
      if (win.isVisible()) {
        const display = screen.getDisplayMatching(win.getBounds());
        const scaleFactor = display.scaleFactor || 1;
        const sources = await desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: {
            width: Math.max(1, Math.round(display.bounds.width * scaleFactor)),
            height: Math.max(1, Math.round(display.bounds.height * scaleFactor)),
          },
        });
        if (
          !liveCaptureActive
          || generation !== liveCaptureGeneration
          || win.isDestroyed()
          || win.webContents.isDestroyed()
        ) return;
        const currentDisplay = screen.getDisplayMatching(win.getBounds());
        if (String(currentDisplay.id) !== String(display.id)) return;
        if (
          liveCaptureActive
          && generation === liveCaptureGeneration
          && !win.isDestroyed()
        ) {
          const source = sources.find((item) => item.display_id === String(display.id))
            || sources.find((item) => item.id.startsWith("screen:"));
          if (!source || source.thumbnail.isEmpty()) {
            throw new Error("No se pudo obtener un fotograma de la pantalla.");
          }

          const area = getCaptureArea(win);
          const size = source.thumbnail.getSize();
          const x = Math.max(0, Math.floor(area.x * size.width));
          const y = Math.max(0, Math.floor(area.y * size.height));
          const right = Math.min(size.width, Math.ceil((area.x + area.width) * size.width));
          const bottom = Math.min(size.height, Math.ceil((area.y + area.height) * size.height));
          if (right <= x || bottom <= y) throw new Error("El área visible de captura no tiene tamaño válido.");

          let frame = source.thumbnail.crop({ x, y, width: right - x, height: bottom - y });
          const frameSize = frame.getSize();
          const scale = Math.min(1, 1920 / Math.max(frameSize.width, frameSize.height));
          if (scale < 1) {
            frame = frame.resize({
              width: Math.max(1, Math.round(frameSize.width * scale)),
              height: Math.max(1, Math.round(frameSize.height * scale)),
            });
          }
          if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
            win.webContents.send("desktop:live-frame", frame.toJPEG(85));
          }
          lastError = "";
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message !== lastError) {
        console.error("No se pudo actualizar el visor de pantalla:", error);
        lastError = message;
      }
    } finally {
      frameInFlight = false;
      if (liveCaptureActive && generation === liveCaptureGeneration && !win.isDestroyed()) {
        liveCaptureTimer = setTimeout(captureFrame, Math.max(0, 1000 / 30 - (Date.now() - startedAt)));
      }
    }
  };

  void captureFrame();
  return true;
}

function discardRecordingSaves(sender) {
  for (const [id, save] of recordingSaves) {
    if (save.sender !== sender) continue;
    recordingSaves.delete(id);
    save.stream.once("close", () => {
      void fs.promises.unlink(save.filePath).catch((error) => {
        if (error.code !== "ENOENT") console.error("No se pudo eliminar una grabación incompleta:", error);
      });
    });
    save.stream.destroy();
  }
}
// ===== Modo manga (mejorado) =====
const CJK_CHAR = "\\u3040-\\u30FF\\u3400-\\u9FFF\\uFF66-\\uFF9F";
const CJK_RE = new RegExp(`[${CJK_CHAR}]`);
const LATIN_LETTER = "A-Za-zÀ-ÖØ-öø-ÿ";

// Une las líneas de un globo. En idiomas con espacios, si una línea termina en guion
// ("ALGO-" + "NUEVO") se une la palabra partida; si termina en "--" o "—" se deja como pausa.
function joinMangaText(parts, joiner) {
  if (joiner === "") return parts.join("");
  return parts.reduce((text, part) => {
    if (!text) return part;
    if (new RegExp(`[${LATIN_LETTER}]-$`).test(text) && !/--$/.test(text) && new RegExp(`^[${LATIN_LETTER}]`).test(part)) {
      return text.slice(0, -1) + part;
    }
    return text + joiner + part;
  }, "");
}

// Corrige errores típicos del OCR de Windows en japonés.
function normalizeJapanese(text) {
  return text
    .normalize("NFKC") // katakana de media anchura y signos de ancho completo → forma estándar
    .replace(new RegExp(`(?<=[${CJK_CHAR}])\\s+(?=[${CJK_CHAR}])`, "gu"), "") // el OCR mete espacios entre caracteres
    .replace(/\s+/g, "")
    // "一" solo es la raya larga después de katakana, o al final después de hiragana. En otro caso es el número uno ("一番", "一緒").
    .replace(/(?<=[\u30A1-\u30FA])一/gu, "ー")
    .replace(/(?<=[\u3041-\u309F])一(?=$|[!?。、…」』）)])/gu, "ー")
    .replace(/(?<=[\u3041-\u30FF])[\-－‐―─]/gu, "ー")
    // En texto vertical la raya larga se lee a veces como "|" o "l".
    .replace(/(?<=[\u3041-\u30FF])[|｜lI]/gu, "ー")
    .replace(/[・.]{2,}|。{2,}|‥+/g, "…")
    .replace(/…{2,}/g, "…")
    .replace(/[!！]+/g, "!").replace(/[?？]+/g, "?")
    .replace(/!\?|\?!/g, "?!");
}

// Texto en mayúsculas (típico de los globos en inglés) → frase normal. Los traductores
// tratan "I CAN'T BELIEVE IT" como siglas y traducen mucho peor que "I can't believe it".
function sentenceCaseEnglish(text) {
  const letters = text.replace(/[^A-Za-z]/g, "");
  if (letters.length < 3) return text;
  const upper = letters.replace(/[^A-Z]/g, "").length;
  if (upper / letters.length < 0.7) return text;
  let result = text.toLowerCase();
  result = result.replace(/(^|[.!?…]\s+|["“(]\s*)([a-z])/g, (_, before, letter) => before + letter.toUpperCase());
  result = result.replace(/\bi\b/g, "I").replace(/\bi'(m|ll|ve|d)\b/g, (_, rest) => `I'${rest}`);
  return result;
}

function normalizeEnglish(text) {
  let result = text
    .normalize("NFKC")
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .replace(/\s+([,.!?…])/g, "$1")
    .replace(/\.{3,}|…+/g, "…")
    .replace(/([!?]){2,}/g, (match) => (match.includes("?") && match.includes("!") ? "?!" : match[0]))
    // Errores típicos del OCR en letra de cómic: "0" por "O" y "1" por "I" dentro de palabras.
    .replace(/(?<![0-9])(0+)(?![0-9])/g, (match, zeros, offset, whole) => {
      const before = whole[offset - 1] ?? "";
      const after = whole[offset + match.length] ?? "";
      return /[A-Za-z]/.test(before) || /[A-Za-z]/.test(after) ? "O".repeat(zeros.length) : match;
    })
    .replace(/\b1(?!(?:st|nd|rd|th)\b)(?=[A-Za-z])|(?<=[A-Za-z])1\b/gi, "I")
    .replace(/\b1\b(?=\s+[A-Za-z])/g, "I")
    .replace(/(?<=\s|^)l(?=\s|')/g, "I");
    // Une honoríficos partidos por el salto de línea: "Kii- chan" → "Kii-chan".
  result = result.replace(/\b([A-Za-z]+)-\s+(chan|kun|san|sama|senpai|sensei|nee|nii)\b/gi, "$1-$2");
  result = fixOcrWords(result);
  result = sentenceCaseEnglish(result);
  return result.trim();
}

// Quita símbolos sueltos que el OCR añade al principio o al final y normaliza el texto del globo.
function cleanMangaText(text, language) {
  if (language === "ja" || language === "zh") {
    return normalizeJapanese(text)
      .replace(new RegExp(`^[^${CJK_CHAR}「『（(]+`, "u"), "")
      .replace(new RegExp(`[^${CJK_CHAR}!?。、」』）)…ー]+$`, "u"), "")
      .trim();
  }
  return normalizeEnglish(text)
    .replace(/^[^A-Za-z0-9"'(¿¡…]+/, "")
    .replace(/[^A-Za-z0-9"').!?…]+$/, "")
    .trim();
}
// Inglés: los globos siempre son renglones horizontales. Se agrupa por altura de letra,
// separación vertical y centrado, sin la lógica de columnas verticales del japonés.
function groupEnglishBubbles(items) {
  const overlap = (a1, a2, b1, b2) => Math.max(0, Math.min(a2, b2) - Math.max(a1, b1));
  const gap = (a1, a2, b1, b2) => Math.max(0, Math.max(a1, b1) - Math.min(a2, b2));
  const near = (A, B) => {
    const a = A.rect, b = B.rect;
    const h = Math.min(a.height, b.height);
    if (h < 0.6 * Math.max(a.height, b.height)) return false; // otro tamaño de letra = otro bloque
    const gapY = gap(a.y, a.y + a.height, b.y, b.y + b.height);
    const gapX = gap(a.x, a.x + a.width, b.x, b.x + b.width);
    const overlapX = overlap(a.x, a.x + a.width, b.x, b.x + b.width);
    const overlapY = overlap(a.y, a.y + a.height, b.y, b.y + b.height);
    const centered = Math.abs((a.x + a.width / 2) - (b.x + b.width / 2)) <= 0.6 * Math.max(a.width, b.width);
    const leftAligned = Math.abs(a.x - b.x) <= 1.5 * h;
    // Renglón siguiente del mismo globo (centrado o alineado a la izquierda).
    if (gapY <= 1.3 * h && (overlapX > 0 || centered) && (centered || leftAligned)) return true;
    // Trozo del mismo renglón que el OCR partió en dos.
    return overlapY >= 0.5 * h && gapX <= 1.2 * h;
  };
  const parent = items.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (let i = 0; i < items.length; i += 1)
    for (let j = i + 1; j < items.length; j += 1)
      if (near(items[i], items[j])) parent[find(j)] = find(i);
  const groups = new Map();
  items.forEach((item, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(item); });
  return [...groups.values()].map((members) => {
    const rows = [];
    for (const m of [...members].sort((a, b) => (a.rect.y + a.rect.height / 2) - (b.rect.y + b.rect.height / 2))) {
      const mid = m.rect.y + m.rect.height / 2;
      const row = rows.find((r) => Math.abs(r.mid - mid) <= 0.5 * Math.min(r.h, m.rect.height));
      if (row) row.items.push(m); else rows.push({ mid, h: m.rect.height, items: [m] });
    }
    const ordered = rows.flatMap((r) => r.items.sort((a, b) => a.rect.x - b.rect.x));
    const left = Math.min(...ordered.map((m) => m.rect.x));
    const top = Math.min(...ordered.map((m) => m.rect.y));
    const right = Math.max(...ordered.map((m) => m.rect.x + m.rect.width));
    const bottom = Math.max(...ordered.map((m) => m.rect.y + m.rect.height));
    return {
      text: cleanMangaText(joinMangaText(ordered.map((m) => m.text), " "), "en"),
      rect: { x: left, y: top, width: right - left, height: bottom - top },
      block: true,
    };
  }).filter((block) => looksLikeEnglish(block.text));
}

// Palabras frecuentes en diálogos de manga/manhwa. Si el OCR lee una palabra que no está
// aquí, se prueban las letras que la fuente de cómic confunde (G↔C/E, R↔P...).
const COMMON_EN = new Set(`a about after again all alone already also always am an and any anyone anything are around as ask at away back bad be because been before being believe best better big bit body boss both boy but by call came can can't care chance come condition could crazy damn day dead did didn't die do does doesn't don't done down each end ended enough even ever every everyone eye face fact fall far fast feel few fight fighting find fine first for forget friend from fuck fucking get girl give go god going gone gonna good got gotta great gross guess guy guys had hand happen happened hard has have he head hear heard hell help her here hey him his hit hold home how huh hurt i if in is isn't it it's just keep kid kill kind know last later leave left let life like little live long look looks lose lot love made make man many matter may maybe me mean mind more most move much must my myself name need never new next nice no noon not nothing now of off oh ok okay old on once one only or other our out over own people place please power pretty probably put quite real really right said same saw say school see seem seen she should shut since so some someone something sorry still stop strong stupid such sure take talk tell than thank thanks that that's the their them then there these they thing think this those though thought through time to today today's together told too took true try trying turn two up us very wait want was way we well were what what's when where which while who whole why will win with won't word work would wrong yeah yes yet you you're your yourself class student teacher fight punch strength`.split(" "));
const OCR_CONFUSIONS = { C: "G", G: "CE", E: "G", P: "R", R: "P", "5": "S", S: "5", "8": "B", B: "8", O: "D", D: "O", U: "V", V: "U", H: "N", N: "H", L: "I", I: "L" };

function fixOcrWord(word) {
  const lower = word.toLowerCase();
  if (word.length < 2 || COMMON_EN.has(lower)) return word;
  const upper = word.toUpperCase();
  let candidates = [upper];
  for (let round = 0; round < 2; round += 1) {
    const next = [];
    for (const candidate of candidates) {
      for (let i = 0; i < candidate.length; i += 1) {
        for (const replacement of OCR_CONFUSIONS[candidate[i]] ?? "") {
          const changed = candidate.slice(0, i) + replacement + candidate.slice(i + 1);
          if (COMMON_EN.has(changed.toLowerCase())) return word === upper ? changed : changed.toLowerCase();
          next.push(changed);
        }
      }
    }
    candidates = next;
  }
  return word;
}

function fixOcrWords(text) {
  return text.replace(/[A-Za-z0-9']+/g, (token) => (/[A-Za-z]/.test(token) ? fixOcrWord(token) : token));
}

// Descarta lecturas basura del OCR ("NIO%A", "tvi5"): se deja el original sin tapar.
function looksLikeEnglish(text) {
  if (!/[A-Za-z]{2,}/.test(text)) return false;
  if (/[%#@$^*_=<>{}\[\]|\\~]/.test(text)) return false;
  const words = text.match(/[A-Za-z0-9']+/g) ?? [];
  if (words.some((w) => /[A-Za-z]/.test(w) && /[0-9]/.test(w))) return false;
  const letters = (text.match(/[A-Za-z]/g) ?? []).length;
  if (letters / text.replace(/\s/g, "").length < 0.7) return false;
  const known = words.filter((w) => COMMON_EN.has(w.toLowerCase().replace(/'s$/, ""))).length;
  if (known === 0 && letters < 6) return false;
  return true;
}



// Modo manga: junta las líneas del OCR que pertenecen al mismo globo de diálogo.
// Columnas verticales (japonés/chino): se leen de derecha a izquierda y de arriba abajo.
function groupMangaLines(lines, language) {
  const scripts = { ja: CJK_RE, zh: CJK_RE, en: /[A-Za-z]/ };
  const script = scripts[language] ?? /\S/;
  const joiner = language === "ja" || language === "zh" ? "" : " ";
  const items = (Array.isArray(lines) ? lines : [])
    .filter((line) => line && line.rect && typeof line.text === "string" && script.test(line.text))
    .map((line) => ({ text: line.text.trim(), rect: { ...line.rect } }))
    .filter((line) => line.rect.width > 0 && line.rect.height > 0);
      if (language === "en") return groupEnglishBubbles(items);
  const isTall0 = (rect) => rect.height >= rect.width * 1.5;
  const isWide0 = (rect) => rect.width >= rect.height * 1.5;
  const glyph = (rect) => (isTall0(rect) ? rect.width : isWide0(rect) ? rect.height : Math.min(rect.width, rect.height));
  // Furigana: letra pequeña (hiragana) pegada encima (horizontal) o a la derecha (vertical) de
  // kanji más grandes. Si se mezcla con el diálogo, el traductor recibe basura ("Hattle", "irod").
  if (language === "ja" || language === "zh") {
    const isRuby = (item) => {
      if (!/^[\u3041-\u309Fー]+$/.test(item.text.replace(/\s+/g, ""))) return false;
      const size = glyph(item.rect);
      return items.some((other) => {
        if (other === item) return false;
        const big = glyph(other.rect);
        if (size > big * 0.6) return false;
        const a = item.rect;
        const b = other.rect;
        const above = a.y + a.height <= b.y + big * 0.3 && b.y - (a.y + a.height) <= big * 0.6
          && a.x + a.width > b.x && a.x < b.x + b.width;
        const right = a.x >= b.x + b.width - big * 0.3 && a.x - (b.x + b.width) <= big * 0.6
          && a.y + a.height > b.y && a.y < b.y + b.height;
        return above || right;
      });
    };
    for (let index = items.length - 1; index >= 0; index -= 1) {
      if (isRuby(items[index])) items.splice(index, 1);
    }
  }
  const isTall = (rect) => rect.height >= rect.width * 1.5;
  const isWide = (rect) => rect.width >= rect.height * 1.5;
  const overlap = (startA, endA, startB, endB) => Math.max(0, Math.min(endA, endB) - Math.max(startA, startB));
  const gap = (startA, endA, startB, endB) => Math.max(0, Math.max(startA, startB) - Math.min(endA, endB));
  const nearShape = (first, second) => {
    const a = first.rect;
    const b = second.rect;
    const gapX = gap(a.x, a.x + a.width, b.x, b.x + b.width);
    const gapY = gap(a.y, a.y + a.height, b.y, b.y + b.height);
    const overlapX = overlap(a.x, a.x + a.width, b.x, b.x + b.width);
    const overlapY = overlap(a.y, a.y + a.height, b.y, b.y + b.height);
    if (isTall(a) && isTall(b)) {
      const width = Math.min(a.width, b.width);
      // Columnas vecinas del mismo globo: casi pegadas y empezando a una altura parecida.
      const sameStart = Math.abs(a.y - b.y) <= 2.5 * width || overlapY >= 0.5 * Math.min(a.height, b.height);
      return (gapX <= 0.8 * width && overlapY >= 0.25 * Math.min(a.height, b.height) && sameStart)
        || (gapY <= 1.0 * width && overlapX >= 0.5 * width);
    }
    if (isWide(a) && isWide(b)) {
      const height = Math.min(a.height, b.height);
      // Renglones vecinos: poca separación vertical y centrados de forma parecida (globos redondos).
      const centerA = a.x + a.width / 2;
      const centerB = b.x + b.width / 2;
      const centered = Math.abs(centerA - centerB) <= 0.6 * Math.max(a.width, b.width);
      return (gapY <= 0.8 * height && overlapX >= 0.2 * Math.min(a.width, b.width) && centered)
        || (gapX <= 1.0 * height && overlapY >= 0.5 * height);
    }
    // Un carácter suelto (cuadrado) junto a una columna o a una línea.
    const size = Math.min(a.width, a.height, b.width, b.height);
    return (gapX <= 0.9 * size && overlapY >= 0.25 * size) || (gapY <= 0.9 * size && overlapX >= 0.25 * size);
  };
  // Solo se unen piezas del mismo tamaño de letra: así los dibujos o efectos de sonido
  // que el OCR lee como texto no se mezclan con el diálogo.
  const charSize = (rect) => (isTall(rect) ? rect.width : isWide(rect) ? rect.height : Math.min(rect.width, rect.height));
  const near = (first, second) => {
    const sizeA = charSize(first.rect);
    const sizeB = charSize(second.rect);
    return Math.min(sizeA, sizeB) >= 0.5 * Math.max(sizeA, sizeB) && nearShape(first, second);
  };
  const parent = items.map((_, index) => index);
  const find = (index) => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  for (let first = 0; first < items.length; first += 1) {
    for (let second = first + 1; second < items.length; second += 1) {
      if (near(items[first], items[second])) parent[find(second)] = find(first);
    }
  }
  const groups = new Map();
  items.forEach((item, index) => {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(item);
  });
  const blocks = [...groups.values()].map((members) => {
    const vertical = (language === "ja" || language === "zh")
      && members.filter((member) => isTall(member.rect)).length * 2 >= members.length;
    let ordered;
    if (vertical) {
      const byColumn = [...members].sort((a, b) => (b.rect.x + b.rect.width / 2) - (a.rect.x + a.rect.width / 2));
      const columns = [];
      for (const member of byColumn) {
        const center = member.rect.x + member.rect.width / 2;
        const column = columns.find((candidate) => Math.abs(candidate.center - center) <= 0.6 * Math.min(candidate.width, member.rect.width));
        if (column) column.items.push(member);
        else columns.push({ center, width: member.rect.width, items: [member] });
      }
      columns.sort((a, b) => b.center - a.center);
      ordered = columns.flatMap((column) => column.items.sort((a, b) => a.rect.y - b.rect.y));
    } else {
      // Agrupa por renglones antes de ordenar: dos trozos del mismo renglón con una "y"
      // ligeramente distinta ya no se leen en orden equivocado.
      const byTop = [...members].sort((a, b) => (a.rect.y + a.rect.height / 2) - (b.rect.y + b.rect.height / 2));
      const rows = [];
      for (const member of byTop) {
        const middle = member.rect.y + member.rect.height / 2;
        const row = rows.find((candidate) => Math.abs(candidate.middle - middle) <= 0.5 * Math.min(candidate.height, member.rect.height));
        if (row) row.items.push(member);
        else rows.push({ middle, height: member.rect.height, items: [member] });
      }
      ordered = rows.flatMap((row) => row.items.sort((a, b) => a.rect.x - b.rect.x));
    }
    const left = Math.min(...ordered.map((member) => member.rect.x));
    const top = Math.min(...ordered.map((member) => member.rect.y));
    const right = Math.max(...ordered.map((member) => member.rect.x + member.rect.width));
    const bottom = Math.max(...ordered.map((member) => member.rect.y + member.rect.height));
    return {
      text: cleanMangaText(joinMangaText(ordered.map((member) => member.text), joiner), language),
      rect: { x: left, y: top, width: right - left, height: bottom - top },
      block: true,
    };
  });
  // Tamaño de letra típico del diálogo de la página (mediana), para descartar logos y títulos gigantes.
  const glyphs = items.map((item) => glyph(item.rect)).sort((a, b) => a - b);
  const typicalGlyph = glyphs[Math.floor(glyphs.length / 2)] ?? 0;
  // Descarta ruido: un solo carácter, o en inglés trozos sin ninguna palabra de 2+ letras.
  return blocks.filter((block) => {
    if (block.text.length < 2) return false;
    // Kanji grande suelto (p. ej. el 鶴 del uniforme) o rótulo de 2 caracteres muy grande: es dibujo, no diálogo.
    const blockGlyph = Math.min(block.rect.width, block.rect.height);
    if ((language === "ja" || language === "zh") && block.text.length <= 2 && typicalGlyph > 0 && blockGlyph > typicalGlyph * 2.5) return false;
    if (language === "en" && !/[A-Za-z]{2,}/.test(block.text)) return false;
    // Onomatopeyas japonesas sueltas (solo katakana repetido, p. ej. "ドドド") no son diálogo.
    if ((language === "ja" || language === "zh") && /^([\u30A0-\u30FF])\1{2,}[ー!?…]*$/.test(block.text)) return false;
    return true;
  });
}
// ===== Cadena de motores de traducción: Azure (si hay clave) → Google → MyMemory → modelo offline =====
const AZURE_SIGNUP_URL = "https://portal.azure.com/#create/Microsoft.CognitiveServicesTextTranslation";

const chainCooldownUntil = { azure: 0, google: 0, mymemory: 0 };
const chainCacheLimit = 5000;
let azureSettings = null;
let chainCache;
let chainCacheTimer;

function engineLanguageCode(engine, language) {
  const code = String(language ?? "").toLowerCase().split("-")[0];
  if (!code || code === "und" || code === "auto") return null;
  if (engine === "azure") return code === "zh" ? "zh-Hans" : code;
  if (engine === "mymemory") return code === "zh" ? "zh-CN" : code;
  return code;
}

function engineLabel(engine) {
  return { azure: "Azure", google: "Google", mymemory: "MyMemory", offline: "Modelo offline" }[engine] ?? engine;
}

function shortEngineError(engine, error) {
  if (engine === "azure" && (error?.status === 401 || error?.status === 403)) return "clave no válida o cuota agotada";
  if (error?.quota) return "cuota agotada";
  if (error?.status) return `HTTP ${error.status}`;
  if (error?.timeout) return "tiempo de espera agotado";
  return String(error?.message ?? "error").slice(0, 80);
}

function cooldownFor(engine, error) {
  if (engine === "azure" && (error?.status === 401 || error?.status === 403)) return 30 * 60 * 1000;
  if (error?.quota) return 3 * 60 * 60 * 1000;
  if (error?.status === 429) return (engine === "google" ? 15 : 2) * 60 * 1000;
  return 60 * 1000;
}

async function chainFetch(url, options = {}, timeoutMs = 4000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await net.fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      const timeoutError = new Error("La solicitud superó el tiempo de espera.");
      timeoutError.timeout = true;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function httpError(label, response) {
  const error = new Error(`${label} respondió con HTTP ${response.status}.`);
  error.status = response.status;
  return error;
}

// Ejecuta una tarea por línea con un máximo de peticiones simultáneas. Las líneas que fallan quedan en null.
async function perLine(lines, limit, worker) {
  const results = new Array(lines.length).fill(null);
  let next = 0;
  let lastError = null;
  let aborted = false;
  await Promise.all(Array.from({ length: Math.min(limit, lines.length) }, async () => {
    while (!aborted && next < lines.length) {
      const index = next;
      next += 1;
      try {
        results[index] = await worker(lines[index]);
      } catch (error) {
        lastError = error;
        if (error?.status === 429 || error?.quota) aborted = true;
      }
    }
  }));
  if (lastError && results.every((result) => result === null)) throw lastError;
  return results;
}

// Parte un texto en trozos de como máximo maxBytes (UTF-8), cortando por frases cuando es posible.
function splitForLimit(text, maxBytes) {
  const sentences = text.match(/[^。！？!?.\n]+[。！？!?.]*/g) ?? [text];
  const chunks = [];
  let current = "";
  for (const sentence of sentences) {
    if (Buffer.byteLength(current + sentence) <= maxBytes) {
      current += sentence;
      continue;
    }
    if (current) chunks.push(current);
    current = "";
    if (Buffer.byteLength(sentence) <= maxBytes) {
      current = sentence;
      continue;
    }
    let piece = "";
    for (const character of sentence) {
      if (Buffer.byteLength(piece + character) > maxBytes) {
        chunks.push(piece);
        piece = "";
      }
      piece += character;
    }
    current = piece;
  }
  if (current) chunks.push(current);
  return chunks.length ? chunks : [text];
}

function decodeBasicEntities(text) {
  return text.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function joinerFor(language) {
  return ["ja", "zh"].includes(String(language ?? "").toLowerCase().split("-")[0]) ? "" : " ";
}

// ---------- Ajustes de Azure (la clave se guarda cifrada con el sistema) ----------
function azureSettingsFile() {
  return path.join(app.getPath("userData"), "azure-translator.json");
}

function loadAzureSettings() {
  if (azureSettings !== null) return azureSettings;
  azureSettings = false;
  try {
    const stored = JSON.parse(fs.readFileSync(azureSettingsFile(), "utf8"));
    if (stored?.key && stored?.region && safeStorage.isEncryptionAvailable()) {
      azureSettings = {
        key: safeStorage.decryptString(Buffer.from(stored.key, "base64")),
        region: String(stored.region),
      };
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("No se pudieron leer los ajustes de Azure:", error.message);
  }
  return azureSettings;
}

function saveAzureSettings(key, region) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("El cifrado seguro del sistema no está disponible; no se guardó la clave.");
  }
  const encrypted = safeStorage.encryptString(key).toString("base64");
  fs.writeFileSync(azureSettingsFile(), JSON.stringify({ key: encrypted, region }), { encoding: "utf8", mode: 0o600 });
  azureSettings = { key, region };
  chainCooldownUntil.azure = 0;
}

function clearAzureSettings() {
  try {
    fs.unlinkSync(azureSettingsFile());
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("No se pudo borrar la clave de Azure:", error.message);
  }
  azureSettings = false;
}

// ---------- Motores ----------
async function requestAzure(texts, from, settings) {
  const url = new URL("https://api.cognitive.microsofttranslator.com/translate");
  url.searchParams.set("api-version", "3.0");
  url.searchParams.set("to", engineTargetCode("azure", currentTargetLanguage()));
  if (from) url.searchParams.set("from", from);
  const headers = {
    "Content-Type": "application/json; charset=UTF-8",
    "Ocp-Apim-Subscription-Key": settings.key,
  };
  if (settings.region && settings.region.toLowerCase() !== "global") headers["Ocp-Apim-Subscription-Region"] = settings.region;
  const response = await chainFetch(url.href, { method: "POST", headers, body: JSON.stringify(texts.map((Text) => ({ Text }))) }, 8000);
  if (!response.ok) throw httpError("Azure Translator", response);
  const payload = await response.json();
  if (!Array.isArray(payload) || payload.length !== texts.length) {
    throw new Error("Azure Translator devolvió una respuesta no válida.");
  }
  return payload.map((item) => {
    const translated = item?.translations?.[0]?.text;
    if (typeof translated !== "string" || !translated.trim()) throw new Error("Azure Translator no devolvió una traducción.");
    return {
      translatedText: translated.trim(),
      sourceLanguage: String(item.detectedLanguage?.language ?? from ?? "und").toLowerCase().split("-")[0],
      targetLanguage: currentTargetLanguage(),
    };
  });
}

async function azureEngine(lines, explicitSource) {
  const settings = loadAzureSettings();
  if (!settings) throw new Error("Azure no está configurado.");
  const from = engineLanguageCode("azure", explicitSource);
  const results = [];
  let start = 0;
  while (start < lines.length) {
    let end = start;
    let size = 0;
    while (end < lines.length && end - start < 100 && size + lines[end].length <= 20000) {
      size += lines[end].length;
      end += 1;
    }
    if (end === start) end = start + 1;
    results.push(...await requestAzure(lines.slice(start, end), from, settings));
    start = end;
  }
  return results;
}

async function googleEngine(lines) {
  if (lines.length === 1) return [await requestGoogleTranslation(lines[0])];
  try {
    const joined = await requestGoogleTranslation(lines.join("\n"));
    const parts = joined.translatedText.split(/\r?\n/).map((part) => part.trim());
    if (parts.length === lines.length && parts.every(Boolean)) {
      return parts.map((translatedText) => ({
        translatedText,
        sourceLanguage: joined.sourceLanguage,
        targetLanguage: joined.targetLanguage,
      }));
    }
  } catch (error) {
    if (error?.status === 429 || error?.offlineFallback) throw error;
  }
  return perLine(lines, 2, (line) => requestGoogleTranslation(line));
}

async function myMemoryTranslate(text, explicitSource) {
  const source = engineLanguageCode("mymemory", explicitSource);
  const target = currentTargetLanguage();
  if (!source) throw new Error("MyMemory necesita conocer el idioma de origen.");
  const translatedParts = [];
  for (const piece of splitForLimit(text, 450)) {
    const url = new URL("https://api.mymemory.translated.net/get");
    url.searchParams.set("q", piece);
    url.searchParams.set("langpair", `${source}|${engineTargetCode("mymemory", target)}`);
    const response = await chainFetch(url.href, {}, 5000);
    if (!response.ok) throw httpError("MyMemory", response);
    const payload = await response.json();
    const translated = payload?.responseData?.translatedText;
    const status = String(payload?.responseStatus ?? "200");
    if (status !== "200" || typeof translated !== "string" || /MYMEMORY WARNING/i.test(translated)) {
      const error = new Error("MyMemory no pudo traducir (cuota diaria agotada o idioma no válido).");
      error.quota = status === "429" || /MYMEMORY WARNING|QUOTA/i.test(`${translated} ${payload?.responseDetails ?? ""}`);
      throw error;
    }
    translatedParts.push(decodeBasicEntities(translated.trim()));
  }
  return { translatedText: translatedParts.join(joinerFor(source)).trim(), sourceLanguage: source.split("-")[0], targetLanguage: target };
}

async function offlineEngine(lines, offlineSource) {
  const results = [];
  for (const line of lines) results.push(await translateOffline(line, offlineSource));
  return results;
}

async function runChainEngine(engine, texts, explicitSource, offlineSource) {
  if (engine === "azure") return azureEngine(texts, explicitSource);
  if (engine === "google") return googleEngine(texts);
  if (engine === "mymemory") return perLine(texts, 2, (text) => myMemoryTranslate(text, offlineSource));
  return offlineEngine(texts, offlineSource);
}

function chainOrder(mode) {
  if (mode === "offline") return ["offline"];
  const order = [];
  if (loadAzureSettings()) order.push("azure");
  order.push("google", "mymemory");
  if (mode === "auto") order.push("offline");
  return order;
}

// ---------- Caché en disco (solo traducciones de motores en línea fiables) ----------
function chainCacheFile() {
  return path.join(app.getPath("userData"), "translation-chain-cache.json");
}

function loadChainCache() {
  if (chainCache) return chainCache;
  chainCache = new Map();
  try {
    const entries = JSON.parse(fs.readFileSync(chainCacheFile(), "utf8"));
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1]?.translatedText === "string") {
          chainCache.set(entry[0], entry[1]);
        }
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("No se pudo leer la caché de traducciones:", error.message);
  }
  return chainCache;
}

// Por privacidad no se guardan líneas largas, con correos o con números largos.
function isChainCacheable(text) {
  return text.length <= 120 && !/@/.test(text) && !/\d{5,}/.test(text);
}

function saveChainCacheSoon() {
  clearTimeout(chainCacheTimer);
  chainCacheTimer = setTimeout(() => {
    const entries = [...loadChainCache()];
    fs.promises.writeFile(chainCacheFile(), JSON.stringify(entries), "utf8")
      .catch((error) => console.warn("No se pudo guardar la caché de traducciones:", error.message));
  }, 2000);
}

// explicitSource: idioma de origen elegido por el usuario (siempre definido).
async function translateWithChain(lines, explicitSource, offlineSource, mode) {
  const cache = loadChainCache();
  const target = currentTargetLanguage();
  const results = lines.map((line) => {
    const cached = cache.get(translationCacheKey(line)) ?? null;
    // Descarta entradas dañadas por un error anterior: traducidas, pero marcadas como ya en el idioma de destino.
    if (cached && cached.sourceLanguage === cached.targetLanguage
      && cached.translatedText.trim().toLowerCase() !== line.trim().toLowerCase()) return null;
    return cached;
  });
  let pending = results.flatMap((result, index) => (result ? [] : [index]));
  if (pending.length === 0) return results;

  const order = chainOrder(mode);
  const now = Date.now();
  const candidates = order.filter((engine) => engine === "offline" || (chainCooldownUntil[engine] ?? 0) <= now);
  if (candidates.length === 0) {
    throw new Error("Los motores en línea están en pausa por exceso de peticiones. Espera unos minutos o descarga un paquete offline.");
  }

  const failures = [];
  for (const engine of candidates) {
    if (pending.length === 0) break;
    if (engine === "mymemory") {
      const mmSource = engineLanguageCode("mymemory", offlineSource);
      if (!mmSource || mmSource === target) continue;
    }
    const texts = pending.map((index) => lines[index]);
    try {
      const output = await runChainEngine(engine, texts, explicitSource, offlineSource);
      console.log(`[Seelens] ${engineLabel(engine)} tradujo ${output.filter(Boolean).length} de ${texts.length} líneas`);
      let stored = false;
      output.forEach((result, position) => {
        if (!result) return;
        const index = pending[position];
        const line = lines[index];
        const unchanged = result.translatedText.trim().toLowerCase() === line.trim().toLowerCase();
        const finalResult = {
          ...result,
          // Si el motor devolvió el mismo texto, la línea ya estaba en el idioma de destino.
          sourceLanguage: unchanged ? target : result.sourceLanguage,
          engine,
        };
        results[index] = finalResult;
        if (engine !== "offline" && engine !== "mymemory" && isChainCacheable(line)) {
          const key = translationCacheKey(line);
          cache.delete(key);
          cache.set(key, finalResult);
          stored = true;
        }
      });
      if (stored) {
        while (cache.size > chainCacheLimit) cache.delete(cache.keys().next().value);
        saveChainCacheSoon();
      }
      pending = pending.filter((index) => !results[index]);
    } catch (error) {
      failures.push(`${engineLabel(engine)}: ${shortEngineError(engine, error)}`);
      console.warn(`[Seelens] ${engineLabel(engine)} falló: ${shortEngineError(engine, error)}`);
      if (engine !== "offline") chainCooldownUntil[engine] = Date.now() + cooldownFor(engine, error);
    }
  }
  if (pending.length > 0) throw new Error(`No se pudo traducir. ${failures.join(" · ")}`);
  return results;
}

async function testAzureSettings(key, region) {
  try {
    await requestAzure(["Hello"], "en", { key, region });
    return { ok: true, message: "Clave válida. Azure quedó activado." };
  } catch (error) {
    if (error?.status === 401 || error?.status === 403) {
      return { ok: false, message: "Azure rechazó la clave o la región. Revisa que sean las del recurso Translator." };
    }
    if (error?.status === 429) return { ok: false, message: "Azure pidió esperar un momento. Inténtalo de nuevo en un minuto." };
    return { ok: false, message: "No se pudo conectar con Azure. Revisa tu conexión y la región." };
  }
}
function registerCaptureHandlers() {
  ipcMain.handle("desktop:start-live-capture", (event) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud de captura no autorizada.");
    const win = mainWindow;
    if (!win || win.isDestroyed()) throw new Error("La ventana de captura ya no está disponible.");
    return startLiveCapture(win);
  });
  ipcMain.handle("desktop:can-capture-behind-window", (event) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud de captura no autorizada.");
    return canCaptureBehindWindow();
  });
  
  ipcMain.on("desktop:set-window-resizable", (event, resizable) => {
    if (!isMainWindowSender(event) || !mainWindow || mainWindow.isDestroyed()) return;
    if (typeof resizable === "boolean") {
      mainWindow.setResizable(resizable);
    }
  });

  ipcMain.handle("desktop:save-jpg", async (event, dataUrl, defaultFileName) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud no autorizada.");
    const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
    if (!match) throw new Error("Imagen JPG no válida.");

    const safeName = String(defaultFileName || "SeeLens-captura").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: path.join(app.getPath("pictures"), `${safeName}.jpg`),
      filters: [{ name: "Imagen JPEG", extensions: ["jpg", "jpeg"] }],
    });

    if (result.canceled || !result.filePath) {
      return false; // El usuario presionó Cancelar
    }

    await fs.promises.writeFile(result.filePath, Buffer.from(match[1], "base64"));
    return true; // Guardado realmente en disco
  });


  ipcMain.handle("ocr-image", async (event, dataUrl) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud OCR no autorizada.");
    if (process.platform !== "win32") throw new Error("El OCR nativo requiere Windows 10/11.");
    if (typeof dataUrl !== "string") throw new Error("La imagen enviada al OCR no es válida.");
    const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
    if (!match || match[1].length > 32 * 1024 * 1024) {
      throw new Error("La imagen OCR debe ser PNG en base64 y no superar 24 MB.");
    }

    const imagePath = path.join(os.tmpdir(), `captura-clara-ocr-${randomUUID()}.png`);
    const imageBytes = Buffer.from(match[1], "base64");
    if (imageBytes.length < 8 || !imageBytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      throw new Error("Los datos recibidos no contienen un PNG válido.");
    }

    const encodedPath = Buffer.from(imagePath, "utf8").toString("base64");
    const scaledImagePath = `${imagePath}.scaled.png`;
    const encodedScaledPath = Buffer.from(scaledImagePath, "utf8").toString("base64");
    const script = `
$ErrorActionPreference = 'Stop'
$ocrOverride = '${currentSourceLanguage()}'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Drawing
$imagePath = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedPath}'))
$scaledImagePath = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedScaledPath}'))
$sourceImage = [System.Drawing.Bitmap]::new($imagePath)
$imageWidth = $sourceImage.Width
$imageHeight = $sourceImage.Height
$scaledWidth = $imageWidth * 2
$scaledHeight = $imageHeight * 2
$scaledBitmap = [System.Drawing.Bitmap]::new($scaledWidth, $scaledHeight)
$graphics = [System.Drawing.Graphics]::FromImage($scaledBitmap)
try {
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $graphics.DrawImage($sourceImage, 0, 0, $scaledWidth, $scaledHeight)
  $scaledBitmap.Save($scaledImagePath, [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
  $graphics.Dispose()
  $scaledBitmap.Dispose()
  $sourceImage.Dispose()
}
$storageFileType = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$streamType = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage, ContentType=WindowsRuntime]
$decoderType = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$bitmapType = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$resultType = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
function Wait-WinRtOperation($operation, [Type]$type) {
  $method = [System.WindowsRuntimeSystemExtensions].GetMethods() |
    Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name.StartsWith('IAsyncOperation') } |
    Select-Object -First 1
  if (-not $method) { throw 'No se encontró el adaptador de operaciones Windows Runtime.' }
  $task = $method.MakeGenericMethod($type).Invoke($null, @($operation))
  $task.GetAwaiter().GetResult()
}
$file = Wait-WinRtOperation ([Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]::GetFileFromPathAsync($scaledImagePath)) $storageFileType
$stream = Wait-WinRtOperation ($file.OpenAsync([Windows.Storage.FileAccessMode, Windows.Storage, ContentType=WindowsRuntime]::Read)) $streamType
$decoder = Wait-WinRtOperation ([Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]::CreateAsync($stream)) $decoderType
$bitmap = Wait-WinRtOperation ($decoder.GetSoftwareBitmapAsync()) $bitmapType
$availableLanguages = @([Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]::AvailableRecognizerLanguages)
$selectedLanguages = New-Object System.Collections.ArrayList
$selectedTags = @()
foreach ($primaryTag in @('en-US', 'es-ES')) {
  $primaryLanguage = [Windows.Globalization.Language]::new($primaryTag)
  [void]$selectedLanguages.Add($primaryLanguage)
  $selectedTags += $primaryTag
}
foreach ($availableLanguage in $availableLanguages) {
  $language = [Windows.Globalization.Language]::new($availableLanguage.LanguageTag)
  $isPrimaryLatin = $availableLanguage.LanguageTag -match '^(en|es)(-|$)'
  $nonLatin = $language.Script -and $language.Script -ne 'Latn'
  if (-not $language.Script) {
    $nonLatin = $availableLanguage.LanguageTag -match '^(ru|bg|uk|be|mk|sr|kk|ky|mn|ja|zh|ko|ar|fa|ur|he|yi|th|hi|bn|ta|te|kn|ml|gu|pa|si|my|km|lo|am|ne|ps|bo|ug|hy|ka|el)(-|$)'
  }
    if ($isPrimaryLatin -and $selectedTags -notcontains $availableLanguage.LanguageTag) {
    [void]$selectedLanguages.Add($language)
    $selectedTags += $availableLanguage.LanguageTag
  }
}
$engines = @()
$profileEngine = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]::TryCreateFromUserProfileLanguages()
if ($profileEngine) {
  $engines += [PSCustomObject]@{ LanguageTag = 'profile'; Engine = $profileEngine }
}
$engines += @(
  foreach ($language in $selectedLanguages) {
    $engine = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]::TryCreateFromLanguage($language)
    if ($engine) {
      [PSCustomObject]@{ LanguageTag = $language.LanguageTag; Engine = $engine }
    }
  }
)
if ($engines.Count -eq 0) { throw 'Windows.Media.Ocr no tiene idiomas OCR instalados para el perfil actual.' }
if ($ocrOverride) {
  $overrideLanguage = $availableLanguages | Where-Object { $_.LanguageTag -match ('^' + $ocrOverride + '(-|$)') } | Select-Object -First 1
  if (-not $overrideLanguage) { throw ("El idioma de OCR '" + $ocrOverride + "' no está instalado en Windows. Agrégalo en Configuración > Hora e idioma > Idioma y región, con la función de reconocimiento óptico de caracteres.") }
  $overrideEngine = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]::TryCreateFromLanguage([Windows.Globalization.Language]::new($overrideLanguage.LanguageTag))
  if (-not $overrideEngine) { throw ("No se pudo iniciar el motor OCR de '" + $ocrOverride + "'.") }
  $engines = @([PSCustomObject]@{ LanguageTag = $overrideLanguage.LanguageTag; Engine = $overrideEngine })
}
  function Test-RectOverlap($first, $second) {
  $left = [Math]::Max([double]$first.x, [double]$second.x)
  $top = [Math]::Max([double]$first.y, [double]$second.y)
  $right = [Math]::Min(([double]$first.x + [double]$first.width), ([double]$second.x + [double]$second.width))
  $bottom = [Math]::Min(([double]$first.y + [double]$first.height), ([double]$second.y + [double]$second.height))
  $intersection = [Math]::Max(0, $right - $left) * [Math]::Max(0, $bottom - $top)
  $smallerArea = [Math]::Min(
    ([double]$first.width * [double]$first.height),
    ([double]$second.width * [double]$second.height)
  )
  if ($smallerArea -le 0) { return $false }
  return (($intersection / $smallerArea) -gt 0.6)
}
function Get-LineScore($text) {
  $compact = [regex]::Replace([string]$text, '\\s', '')
  if ($compact.Length -eq 0) { return 0.0 }
  $letters = [regex]::Matches($compact, '\\p{L}').Count
  $junk = [regex]::Matches($compact, '[#\\[\\]{}|\u2022\u00B7<>~^_]').Count
  $mixedDigits = [regex]::Matches($compact, '(?<=\\p{L})\\d|\\d(?=\\p{L})').Count
  return ([double]$letters - 2.0 * $junk - 1.5 * $mixedDigits) / [double]$compact.Length
}
function New-WordsSegment($segmentWords) {
  $items = @($segmentWords)
  if ($items.Count -eq 0) { return $null }
  $spaceless = [regex]::IsMatch((($items | ForEach-Object { $_.Text }) -join ''), '[\\u3040-\\u30FF\\u3400-\\u9FFF\\u0E00-\\u0E7F]')
  $segLeft = ($items | ForEach-Object { $_.BoundingRect.X } | Measure-Object -Minimum).Minimum
  $segTop = ($items | ForEach-Object { $_.BoundingRect.Y } | Measure-Object -Minimum).Minimum
  $segRight = ($items | ForEach-Object { $_.BoundingRect.X + $_.BoundingRect.Width } | Measure-Object -Maximum).Maximum
  $segBottom = ($items | ForEach-Object { $_.BoundingRect.Y + $_.BoundingRect.Height } | Measure-Object -Maximum).Maximum
  return [PSCustomObject]@{
        text = (($items | ForEach-Object { $_.Text }) -join $(if ($spaceless) { '' } else { ' ' }))
    rect = [PSCustomObject]@{
      x = [double]$segLeft
      y = [double]$segTop
      width = [double]($segRight - $segLeft)
      height = [double]($segBottom - $segTop)
    }
  }
}  
$mergedLines = New-Object System.Collections.ArrayList
foreach ($engineEntry in $engines) {
  $result = Wait-WinRtOperation ($engineEntry.Engine.RecognizeAsync($bitmap)) $resultType
  foreach ($line in $result.Lines) {
    $words = @($line.Words)
    if ($words.Count -eq 0 -or [string]::IsNullOrWhiteSpace($line.Text)) { continue }
        $avgHeight = ($words | ForEach-Object { $_.BoundingRect.Height } | Measure-Object -Average).Average
    $segments = New-Object System.Collections.ArrayList
    $currentWords = New-Object System.Collections.ArrayList
    foreach ($word in $words) {
      $isSeparator = [regex]::IsMatch($word.Text, '^[\\|\\[\\]{}#\u2022\u00B7\u00A6/\\\\_~<>]+$')
      if ($isSeparator) {
        $seg = New-WordsSegment $currentWords
        if ($seg) { [void]$segments.Add($seg) }
        $currentWords = New-Object System.Collections.ArrayList
        continue
      }
      if ($currentWords.Count -gt 0) {
        $prev = $currentWords[$currentWords.Count - 1]
        $gap = $word.BoundingRect.X - ($prev.BoundingRect.X + $prev.BoundingRect.Width)
        if ($gap -gt ($avgHeight * 0.9)) {
          $seg = New-WordsSegment $currentWords
          if ($seg) { [void]$segments.Add($seg) }
          $currentWords = New-Object System.Collections.ArrayList
        }
      }
      [void]$currentWords.Add($word)
    }
    $seg = New-WordsSegment $currentWords
    if ($seg) { [void]$segments.Add($seg) }

    foreach ($candidate in $segments) {
      $rect = $candidate.rect
      $isDuplicate = $false
      $hasCyrillic = [regex]::IsMatch($candidate.text, '[\\u0400-\\u052F]')
      for ($index = 0; $index -lt $mergedLines.Count; $index++) {
        $existing = $mergedLines[$index]
        if (Test-RectOverlap $rect $existing.rect) {
          $existingHasCyrillic = [regex]::IsMatch($existing.text, '[\\u0400-\\u052F]')
          $candidateBetter = (Get-LineScore $candidate.text) -gt ((Get-LineScore $existing.text) + 0.05)
          $existingLooksClean = (Get-LineScore $existing.text) -ge 0.6
          if (($hasCyrillic -and -not $existingHasCyrillic -and -not $existingLooksClean) -or (-not $hasCyrillic -and -not $existingHasCyrillic -and $candidateBetter)) {
            $mergedLines[$index] = $candidate
          }
          $isDuplicate = $true
          break
        }
      }
      if (-not $isDuplicate) {
        [void]$mergedLines.Add($candidate)
      }
    }
  }
}
$lines = @(
  foreach ($line in $mergedLines) {
    [PSCustomObject]@{
      text = $line.text
      rect = [PSCustomObject]@{
        x = [double]($line.rect.x / 2)
        y = [double]($line.rect.y / 2)
        width = [double]($line.rect.width / 2)
        height = [double]($line.rect.height / 2)
      }
    }
  }
)
$output = [PSCustomObject]@{
  imageWidth = [int]$imageWidth
  imageHeight = [int]$imageHeight
  lines = $lines
}
[Console]::Out.Write(($output | ConvertTo-Json -Compress -Depth 6))
`;

    let imageWritten = false;
    try {
      await fs.promises.writeFile(imagePath, imageBytes, { flag: "wx" });
      imageWritten = true;
      return await new Promise((resolve, reject) => {
        execFile(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-Command", script],
          { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024, encoding: "utf8" },
          (error, stdout, stderr) => {
            if (String(stderr).trim()) {
              console.error("Windows.Media.Ocr PowerShell stderr:", String(stderr).trim());
            }
            if (error) {
              const details = String(stderr || stdout || error.message).trim();
              reject(new Error(`Windows.Media.Ocr falló: ${details}`));
              return;
            }
            try {
              const result = JSON.parse(String(stdout).trim());
              if (
                !Number.isFinite(result.imageWidth)
                || !Number.isFinite(result.imageHeight)
                || !Array.isArray(result.lines)
              ) {
                throw new Error("Windows.Media.Ocr devolvió datos de imagen no válidos.");
              }
              if (mangaLanguage) result.lines = groupMangaLines(result.lines, mangaLanguage);
              resolve(result);
            } catch (parseError) {
              reject(new Error(`No se pudo interpretar la respuesta de Windows.Media.Ocr: ${parseError.message}`));
            }
          },
        );
      });
    } finally {
      if (imageWritten) {
        for (const temporaryPath of [imagePath, scaledImagePath]) {
          await fs.promises.unlink(temporaryPath).catch((error) => {
            if (error.code !== "ENOENT") console.error("No se pudo borrar una imagen temporal del OCR:", error);
          });
        }
      }
    }
  });
  ipcMain.on("desktop:set-translation-enabled", (event, enabled) => {
    if (!isMainWindowSender(event)) return;
    if (typeof enabled !== "boolean") {
      console.warn("Se ignoró un estado de traducción no válido.");
      return;
    }
    translationEnabled = enabled;
    if (enabled && mainWindow) {
      startGlobalWheelListener(mainWindow);
    } else {
      stopGlobalWheelListener();
    }
  });

  ipcMain.on("desktop:set-translation-panel-bounds", (event, bounds) => {
    if (!isMainWindowSender(event)) return;
    if (bounds === null) {
      translationPanelBounds = undefined;
      return;
    }
    if (
      !bounds
      || !Number.isFinite(bounds.x)
      || !Number.isFinite(bounds.y)
      || !Number.isFinite(bounds.width)
      || !Number.isFinite(bounds.height)
      || bounds.width <= 0
      || bounds.height <= 0
    ) {
      console.warn("Se ignoraron coordenadas inválidas del panel de traducción.");
      return;
    }
    translationPanelBounds = bounds;
  });
  ipcMain.handle("desktop:translate-lines-legacy", async (event, inputLines, sourceLanguage, requestedMode) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud de traducción no autorizada.");
    if (mangaLanguage) sourceLanguage = mangaLanguage;
    if (!Array.isArray(inputLines) || inputLines.length < 1 || inputLines.length > 500) {
      throw new Error("La solicitud debe contener entre 1 y 500 líneas.");
    }
    const lines = inputLines.map((line) => {
      if (typeof line !== "string") throw new Error("Una línea para traducir no es válida.");
      return line.trim();
    });
    if (lines.some((line) => !line || line.length > 2000)) {
      throw new Error("Cada línea debe contener entre 1 y 2000 caracteres.");
    }
    if (sourceLanguage !== undefined && typeof sourceLanguage !== "string") {
      throw new Error("El idioma de origen no es válido.");
    }
    const mode = requestedMode ?? translationMode;
    if (!["auto", "online", "offline"].includes(mode)) {
      throw new Error("El modo de traducción no es válido.");
    }
    const batchSize = 3;
    const translatedResults = [];
    if (mode !== "offline" && !(mode === "auto" && Date.now() < googleTranslateCooldownUntil)) {
      try {
        const batched = [];
        for (let start = 0; start < lines.length;) {
          let end = start;
          let size = 0;
          while (end < lines.length && end - start < 15 && size + lines[end].length <= 1200) {
            size += lines[end].length + 1;
            end += 1;
          }
          if (end === start) end = start + 1;
          const chunkResults = await requestGoogleTranslationBatch(lines.slice(start, end));
          start = end;
          if (!chunkResults) break;
          batched.push(...chunkResults);
        }
        if (batched.length === lines.length) return batched;
      } catch (error) {
        if (mode === "online" || !(error?.status === 429 || error?.offlineFallback)) throw error;
        googleTranslateCooldownUntil = Date.now() + googleTranslateCooldownMs;
      }
    }
    for (let index = 0; index < lines.length; index += batchSize) {
      const batch = lines.slice(index, index + batchSize);
      const batchResults = await Promise.all(batch.map(async (line) => {
        if (mode === "offline") return translateOffline(line, sourceLanguage);
        if (mode === "online") return requestGoogleTranslation(line);
        if (Date.now() < googleTranslateCooldownUntil) {
          return translateOffline(line, sourceLanguage);
        }
        try {
          return await requestGoogleTranslation(line);
        } catch (error) {
          if (error?.status === 429 || error?.offlineFallback) {
            googleTranslateCooldownUntil = Date.now() + googleTranslateCooldownMs;
            return translateOffline(line, sourceLanguage);
          }
          throw error;
        }
      }));
      translatedResults.push(...batchResults);
    }

    return translatedResults;
  });
    ipcMain.handle("desktop:translate-lines", async (event, inputLines, sourceLanguage, requestedMode) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud de traducción no autorizada.");
    if (!Array.isArray(inputLines) || inputLines.length < 1 || inputLines.length > 500) {
      throw new Error("La solicitud debe contener entre 1 y 500 líneas.");
    }
    const lines = inputLines.map((line) => {
      if (typeof line !== "string") throw new Error("Una línea para traducir no es válida.");
      return line.trim();
    });
    if (lines.some((line) => !line || line.length > 2000)) {
      throw new Error("Cada línea debe contener entre 1 y 2000 caracteres.");
    }
    if (sourceLanguage !== undefined && typeof sourceLanguage !== "string") {
      throw new Error("El idioma de origen no es válido.");
    }
    const mode = requestedMode ?? translationMode;
    if (!["auto", "online", "offline"].includes(mode)) {
      throw new Error("El modo de traducción no es válido.");
    }
    const explicitSource = currentSourceLanguage();
    return translateWithChain(lines, explicitSource, explicitSource ?? sourceLanguage, mode);
  });
  ipcMain.handle("desktop:azure-status", (event) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud no autorizada.");
    const settings = loadAzureSettings();
    return { configured: Boolean(settings), region: settings ? settings.region : "" };
  });
  ipcMain.handle("desktop:azure-save", async (event, key, region) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud no autorizada.");
    const cleanKey = typeof key === "string" ? key.trim() : "";
    const cleanRegion = typeof region === "string" ? region.trim().toLowerCase() : "";
    if (!/^[\w-]{16,200}$/.test(cleanKey)) return { ok: false, message: "La clave no parece válida. Cópiala completa desde Azure." };
    if (!/^[a-z0-9-]{3,40}$/.test(cleanRegion)) return { ok: false, message: "La región no parece válida (por ejemplo: eastus)." };
    const result = await testAzureSettings(cleanKey, cleanRegion);
    if (!result.ok) return result;
    try {
      saveAzureSettings(cleanKey, cleanRegion);
    } catch (error) {
      return { ok: false, message: error.message };
    }
    return result;
  });
  ipcMain.handle("desktop:azure-clear", (event) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud no autorizada.");
    clearAzureSettings();
  });
  ipcMain.on("desktop:azure-signup", (event) => {
    if (!isMainWindowSender(event)) return;
    void shell.openExternal(AZURE_SIGNUP_URL);
  });
    // ===== Motor Gemini del Modo Manga =====
  ipcMain.handle("desktop:manga-gemini", async (event, dataUrl, options) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud no autorizada.");
    return geminiManga.translateMangaPage(dataUrl, mangaLanguage, {
      quality: options?.quality === true,
      manual: options?.manual !== false,
    });
  }); 
  ipcMain.handle("desktop:gemini-status", (event) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud no autorizada.");
    return geminiManga.status();
  });
  ipcMain.handle("desktop:gemini-save", async (event, key) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud no autorizada.");
    return geminiManga.saveKey(key);
  });
  ipcMain.handle("desktop:gemini-clear", (event) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud no autorizada.");
    geminiManga.clearKey();
  });
  ipcMain.on("desktop:gemini-signup", (event) => {
    if (!isMainWindowSender(event)) return;
    void shell.openExternal(geminiManga.GEMINI_SIGNUP_URL);
  });
  
    registerGeminiKeyWindow({
    getMainWindow: () => mainWindow,
    isMainWindowSender,
    geminiManga,
  });
  registerAzureKeyWindow({
    getMainWindow: () => mainWindow,
    isMainWindowSender,
    azure: {
      signupUrl: AZURE_SIGNUP_URL,
      status: () => {
        const settings = loadAzureSettings();
        return { configured: Boolean(settings), region: settings ? settings.region : "" };
      },
      save: async (key, region) => {
        const cleanKey = typeof key === "string" ? key.replace(/\s+/g, "") : "";
        const cleanRegion = typeof region === "string" ? region.trim().toLowerCase() : "";
        if (!/^[\w-]{16,200}$/.test(cleanKey)) return { ok: false, message: "La clave no parece válida. Cópiala completa desde Azure." };
        if (!/^[a-z0-9-]{3,40}$/.test(cleanRegion)) return { ok: false, message: "La región no parece válida (por ejemplo: eastus)." };
        const result = await testAzureSettings(cleanKey, cleanRegion);
        if (!result.ok) return result;
        try {
          saveAzureSettings(cleanKey, cleanRegion);
        } catch (error) {
          return { ok: false, message: error.message };
        }
        return result;
      },
      clear: () => clearAzureSettings(),
    },
  });

  ipcMain.on("desktop:set-translation-mode", (event, mode) => {
    if (!isMainWindowSender(event)) return;
    if (!["auto", "online", "offline"].includes(mode)) {
      console.warn("Se ignoró un modo de traducción no válido.");
      return;
    }
    translationMode = mode;
  });

  ipcMain.on("desktop:set-translation-languages", (event, source, target) => {
    if (!isMainWindowSender(event)) return;
    translationSourceLanguage = typeof source === "string" && /^[a-z]{2,3}$/.test(source) ? source : "en";
    translationTargetLanguage = typeof target === "string" && /^[a-z]{2,3}$/.test(target) ? target : "es";
  });

  // Idiomas con OCR instalado en Windows = los idiomas "habilitados" del usuario.
  let ocrLanguagesCache = null;
  ipcMain.handle("desktop:ocr-languages", async (event) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud no autorizada.");
    if (ocrLanguagesCache) return ocrLanguagesCache;
    const fallback = ["en", "es"];
    if (process.platform !== "win32") return fallback;
    const script = `
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$tags = @([Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })
ConvertTo-Json -Compress -InputObject $tags
`;
    return new Promise((resolve) => {
      execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-Command", script],
        { windowsHide: true, timeout: 15000, encoding: "utf8" },
        (error, stdout) => {
          if (error) return resolve(fallback);
          try {
            const parsed = JSON.parse(String(stdout).trim());
            const codes = [...new Set((Array.isArray(parsed) ? parsed : [parsed])
              .map((tag) => String(tag).toLowerCase().split("-")[0])
              .filter((code) => /^[a-z]{2,3}$/.test(code)))];
            ocrLanguagesCache = codes.length > 0 ? codes : fallback;
            resolve(ocrLanguagesCache);
          } catch {
            resolve(fallback);
          }
        },
      );
    });
  });

  let ocrInstallRunning = false;
  ipcMain.handle("desktop:install-ocr-language", async (event, code) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud no autorizada.");
    if (process.platform !== "win32") return { ok: false, message: "Solo disponible en Windows." };
    if (typeof code !== "string" || !/^[a-z]{2,3}$/.test(code)) return { ok: false, message: "Idioma no válido." };
    if (ocrInstallRunning) return { ok: false, message: "Ya hay una instalación en curso." };
    ocrInstallRunning = true;
    try {
      // Windows busca el paquete exacto (por ejemplo fr-FR): la app no necesita una tabla de idiomas.
      const inner = `$ErrorActionPreference = 'Stop'
$cap = Get-WindowsCapability -Online | Where-Object { $_.Name -like 'Language.OCR~~~${code}-*' } | Select-Object -First 1
if (-not $cap) { exit 3 }
if ($cap.State -ne 'Installed') { Add-WindowsCapability -Online -Name $cap.Name | Out-Null }`;
      const encoded = Buffer.from(inner, "utf16le").toString("base64");
      const script = `$ErrorActionPreference = 'Stop'; $p = Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded}'; exit $p.ExitCode`;
      const exitCode = await new Promise((resolve) => {
        execFile(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-Command", script],
          { windowsHide: true, timeout: 15 * 60 * 1000 },
          (error) => resolve(error ? (typeof error.code === "number" ? error.code : 1) : 0),
        );
      });
      ocrLanguagesCache = null; // fuerza a leer de nuevo la lista de idiomas
      if (exitCode === 3) return { ok: false, message: "Windows no ofrece reconocimiento de texto para ese idioma." };
      if (exitCode !== 0) {
        return { ok: false, message: "No se pudo instalar. Acepta el permiso de administrador o usa «Abrir idiomas de Windows»." };
      }
      return { ok: true, message: "Idioma instalado." };
    } finally {
      ocrInstallRunning = false;
    }
  });
  
  ipcMain.on("desktop:open-language-settings", (event) => {
    if (!isMainWindowSender(event)) return;
    void shell.openExternal("ms-settings:regionlanguage");
  });

    ipcMain.on("desktop:set-manga-language", (event, language) => {
    if (!isMainWindowSender(event)) return;
    const next = ["ja", "en"].includes(language) ? language : null;
    // Cambiar de idioma o apagar el modo manga borra el contexto del capítulo.
    if (next !== mangaLanguage) geminiManga.resetContext();
    mangaLanguage = next;
  });
  ipcMain.on("desktop:set-window-shape", (event, rects) => {
    if (!isMainWindowSender(event) || !mainWindow || mainWindow.isDestroyed()) return;
    if (process.platform === "darwin") return;
    if (rects === null) {
      setFullWindowShape(mainWindow);
      return;
    }
    const bounds = mainWindow.getBounds();
    if (!Array.isArray(rects) || rects.length < 1 || rects.length > 10) {
      console.warn("Se ignoraron regiones inválidas de la ventana.");
      return;
    }
    const validRects = rects.filter((rect) => (
      rect
      && Number.isFinite(rect.x)
      && Number.isFinite(rect.y)
      && Number.isFinite(rect.width)
      && Number.isFinite(rect.height)
      && rect.x >= 0
      && rect.y >= 0
      && rect.width > 0
      && rect.height > 0
      && rect.x + rect.width <= bounds.width
      && rect.y + rect.height <= bounds.height
    ));
    if (validRects.length !== rects.length) {
      console.warn("Se ignoraron regiones fuera de los límites de la ventana.");
      return;
    }
    mainWindow.setShape(validRects);
  });
  ipcMain.handle("desktop:offline-list-packs", (event) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud de paquetes Offline no autorizada.");
    return Object.entries(offlineLanguagePacks).map(([id, pack]) => ({
      id,
      name: pack.name,
      modelId: pack.modelId,
      size: pack.size,
      downloaded: isModelDownloaded(pack.modelId),
    }));
  });
  ipcMain.handle("desktop:offline-download-pack", async (event, packId) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud de descarga no autorizada.");
    if (typeof packId !== "string" || !offlineLanguagePacks[packId]) {
      throw new Error("Paquete de idioma no válido.");
    }
    const modelId = offlineLanguagePacks[packId].modelId;
    if (isModelDownloaded(modelId)) {
      sendOfflineProgress(event, packId, 100);
      return true;
    }
    if (offlineDownloads.has(packId)) return offlineDownloads.get(packId);

    const download = (async () => {
      sendOfflineProgress(event, packId, 0);
      const fileProgress = new Map();
      let lastProgress = 0;
      const { pipeline } = await getTransformers();
      const translationPipeline = await pipeline("translation", offlineLanguagePacks[packId].modelId, {
        progress_callback: (update) => {
          if (typeof update?.file === "string" && Number.isFinite(update.loaded)) {
            fileProgress.set(update.file, {
              loaded: update.status === "done" && Number.isFinite(update.total) ? update.total : update.loaded,
              total: update.total,
            });
          }
          const totals = [...fileProgress.values()].filter((item) => Number.isFinite(item.total) && item.total > 0);
          const totalBytes = totals.reduce((sum, item) => sum + item.total, 0);
          const loadedBytes = totals.reduce((sum, item) => sum + Math.min(item.loaded, item.total), 0);
          if (totalBytes > 0) lastProgress = Math.max(lastProgress, Math.min(99, Math.floor(loadedBytes / totalBytes * 100)));
          sendOfflineProgress(event, packId, lastProgress);
        },
      });
      offlinePipelines.set(packId, translationPipeline);
      successfulOfflineModels.add(modelId);
      sendOfflineProgress(event, packId, 100);
      return true;
    })();
    offlineDownloads.set(packId, download);
    try {
      return await download;
    } finally {
      offlineDownloads.delete(packId);
    }
  });
  ipcMain.handle("desktop:offline-delete-pack", async (event, packId) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud de eliminación no autorizada.");
    if (typeof packId !== "string" || !offlineLanguagePacks[packId]) {
      throw new Error("Paquete de idioma no válido.");
    }
    if (offlineDownloads.has(packId)) throw new Error("Espera a que termine la descarga antes de eliminar el paquete.");
    const modelId = offlineLanguagePacks[packId].modelId;
    offlinePipelines.delete(packId);
    successfulOfflineModels.delete(modelId);
    await Promise.all(offlineModelCacheRoots(modelId).map((modelPath) => (
      fs.promises.rm(modelPath, { recursive: true, force: true })
    )));
    return true;
  });
  ipcMain.on("desktop:minimize", (event) => {
    if (isMainWindowSender(event)) mainWindow.minimize();
  });
  ipcMain.on("desktop:close", (event) => {
    if (isMainWindowSender(event)) mainWindow.close();
  });
  ipcMain.on("desktop:get-install-stamp", (event) => {
    if (!isMainWindowSender(event)) {
      event.returnValue = "default";
      return;
    }
    try {
      const stats = fs.statSync(app.getPath("exe"));
      const createdMs = stats.birthtimeMs && stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.mtimeMs;
      event.returnValue = String(Math.floor(createdMs));
    } catch {
      event.returnValue = "default";
    }
  });
  ipcMain.handle("desktop:recording-save-start", async (event, fileName, extension) => {
    if (!isMainWindowSender(event)) throw new Error("Solicitud de guardado no autorizada.");
    if (typeof fileName !== "string") throw new Error("Nombre de archivo no válido.");
    const safeExtension = extension === "mp4" ? "mp4" : "webm";
    const safeName = fileName.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim() || "Grabación";
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: path.join(app.getPath("videos"), `${safeName}.${safeExtension}`),
      filters: [{ name: "Video", extensions: [safeExtension] }],
    });
    if (result.canceled || !result.filePath) return null;

    const stream = fs.createWriteStream(result.filePath);
    try {
      await once(stream, "open");
    } catch (error) {
      stream.destroy();
      throw error;
    }
    const id = randomUUID();
    recordingSaves.set(id, { filePath: result.filePath, sender: event.sender, stream });
    return id;
  });
  ipcMain.handle("desktop:recording-save-chunk", async (event, id, chunk) => {
    const save = getRecordingSave(event, id);
    if (!(chunk instanceof Uint8Array) || chunk.byteLength > 4 * 1024 * 1024) {
      throw new Error("Fragmento de grabación no válido.");
    }
    await new Promise((resolve, reject) => {
      save.stream.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength), (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  });
  ipcMain.handle("desktop:recording-save-finish", async (event, id) => {
    const save = getRecordingSave(event, id);
    save.stream.end();
    try {
      await once(save.stream, "finish");
      recordingSaves.delete(id);
      return true;
    } catch (error) {
      recordingSaves.delete(id);
      save.stream.destroy();
      await fs.promises.unlink(save.filePath).catch((unlinkError) => {
        if (unlinkError.code !== "ENOENT") throw unlinkError;
      });
      throw error;
    }
  });
  ipcMain.handle("desktop:recording-save-abort", async (event, id) => {
    const save = getRecordingSave(event, id);
    recordingSaves.delete(id);
    save.stream.destroy();
    await fs.promises.unlink(save.filePath).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  });

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const trustedPage = isMainWindowContents(webContents) && webContents.getURL().startsWith("file://");
    const allowed = new Set(["media", "display-capture", "clipboard-read", "clipboard-sanitized-write"]);
    callback(trustedPage && allowed.has(permission));
  });

  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const win = mainWindow;
      if (!win || win.isDestroyed() || !canCaptureBehindWindow(win)) {
        throw new Error("La vista en vivo requiere Windows 10 versión 2004 o posterior.");
      }
      win.setContentProtection(true);
      const display = screen.getDisplayMatching(win.getBounds());
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 0, height: 0 },
      });
      const source = sources.find((item) => item.display_id === String(display.id))
        || sources.find((item) => item.id.startsWith("screen:"));
      if (!source) throw new Error("No se encontró una pantalla para capturar.");
      callback({
        video: source,
        ...(request.audioRequested ? { audio: "loopback" } : {}),
      });
    } catch (error) {
      console.error("No se pudo iniciar la captura de escritorio:", error);
      callback({});
    }
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 720,
    height: 420,
    minWidth: 360,
    minHeight: 150,
    frame: false,
    transparent: false,
    backgroundColor: "#111111",
    alwaysOnTop: true,
    resizable: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = win;
  let windowInteractionTimer;
  let windowInteractionActive = false;
  const reportWindowInteraction = () => {
    if (!windowInteractionActive && !win.webContents.isDestroyed()) {
      windowInteractionActive = true;
      win.webContents.send("desktop:window-interaction", true);
    }
    if (windowInteractionTimer) clearTimeout(windowInteractionTimer);
    windowInteractionTimer = setTimeout(() => {
      windowInteractionTimer = undefined;
      if (windowInteractionActive && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        windowInteractionActive = false;
        win.webContents.send("desktop:window-interaction", false);
      }
    }, 300);
  };
  win.on("move", reportWindowInteraction);
  win.on("resize", () => {
    setFullWindowShape(win);
    reportWindowInteraction();
  });

  win.setAlwaysOnTop(true);
  if (canCaptureBehindWindow(win)) win.setContentProtection(true);
  const showWhenReady = () => {
    if (win && !win.isDestroyed()) {
      win.show();
    }
  };
  win.once("ready-to-show", showWhenReady);
    win.once("close", () => {
    if (!win || win.isDestroyed()) return;
    if (windowInteractionTimer) clearTimeout(windowInteractionTimer);
    windowInteractionTimer = undefined;
    windowInteractionActive = false;
    stopLiveCapture();
    stopGlobalWheelListener(); // <-- Agrega esta línea
    win.removeListener("ready-to-show", showWhenReady);
    win.setContentProtection(false);
    discardRecordingSaves(win.webContents);
  });

  win.once("closed", () => {
    if (mainWindow === win) {
      mainWindow = undefined;
      translationEnabled = true;
      translationPanelBounds = undefined;
    }
  });
  if (win && !win.isDestroyed()) {
    void win.loadFile(path.join(__dirname, "..", "dist-desktop", "desktop.html"), { hash: "/" });
  }
}

app.whenReady().then(() => {
  offlineCacheDir = path.join(app.getPath("userData"), "offline-models");
  registerCaptureHandlers();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});


