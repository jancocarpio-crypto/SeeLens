const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { execFile } = require("node:child_process");
const { app, BrowserWindow, desktopCapturer, dialog, ipcMain, net, screen, session } = require("electron");

let mainWindow;
let translationEnabled = true;
let translationPanelBounds;
let translationMode = "auto";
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
  const url = new URL("https://translate.googleapis.com/translate_a/single");
  url.searchParams.set("client", "gtx");
  url.searchParams.set("sl", "auto");
  url.searchParams.set("tl", "es");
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
    return { translatedText, sourceLanguage, targetLanguage: "es" };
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
    targetLanguage: "es",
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
  const results = lines.map((line) => cache.get(line) ?? null);
  const missing = results.flatMap((result, index) => (result ? [] : [index]));
  if (missing.length === 0) return results;
  const fresh = await requestGoogleTranslationBatchRaw(missing.map((index) => lines[index]));
  if (!fresh) return null;
  missing.forEach((originalIndex, position) => {
    const line = lines[originalIndex];
    results[originalIndex] = fresh[position];
    if (isCacheableLine(line)) {
      cache.delete(line);
      cache.set(line, {
        translatedText: fresh[position].translatedText,
        sourceLanguage: fresh[position].sourceLanguage,
        targetLanguage: "es",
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
  const selectedEntry = Object.entries(offlineLanguagePacks)
    .find(([, pack]) => pack.sourceLanguage === normalizedLanguage);
  const selectedPackId = selectedEntry?.[0];
  if (!selectedPackId) {
    throw new Error(`No hay un paquete Offline compatible con el idioma "${normalizedLanguage || "desconocido"}".`);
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
  $segLeft = ($items | ForEach-Object { $_.BoundingRect.X } | Measure-Object -Minimum).Minimum
  $segTop = ($items | ForEach-Object { $_.BoundingRect.Y } | Measure-Object -Minimum).Minimum
  $segRight = ($items | ForEach-Object { $_.BoundingRect.X + $_.BoundingRect.Width } | Measure-Object -Maximum).Maximum
  $segBottom = ($items | ForEach-Object { $_.BoundingRect.Y + $_.BoundingRect.Height } | Measure-Object -Maximum).Maximum
  return [PSCustomObject]@{
    text = (($items | ForEach-Object { $_.Text }) -join ' ')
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
  ipcMain.on("desktop:set-translation-mode", (event, mode) => {
    if (!isMainWindowSender(event)) return;
    if (!["auto", "online", "offline"].includes(mode)) {
      console.warn("Se ignoró un modo de traducción no válido.");
      return;
    }
    translationMode = mode;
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
