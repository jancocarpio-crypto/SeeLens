// ARCHIVO: src/components/recorder/useScreenTranslation.ts  (v7 · misma página aunque cambie la resolución, p. ej. al congelar)
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { CropRect } from "./crop";
import type {
  DesktopOcrLine,
  DesktopOcrResult,
  DesktopMangaGeminiResult,
  DesktopTranslatedLine,
  DesktopTranslationMode,
} from "@/types/desktop";
import {
  OCR_INTERVAL_MS,
  canvasSignature,
  createInvertedOcrCopy,
  guessSourceLanguage,
  hasDarkOcrRegions,
  languageName,
  normalizeOcrText,
  snapshotCanvas,
  snapshotSelection,
} from "./translation";

type OcrDiagnostic = {
  id: number;
  time: string;
  canvas: string;
  ocr: string;
  translation: string;
};

type Session = {
  active: boolean;
  busy: boolean;
  rerunRequested: boolean;
};

// Tiempo máximo que se espera a que la imagen deje de cambiar (por ejemplo, un video en reproducción).
const MAX_STABILITY_WAIT_MS = 3000;

// ===== "Misma página": evita re-enviar a Gemini por cambios mínimos =====
// La firma exacta (canvasSignature) cambia con cualquier píxel: el cursor, un parpadeo,
// un GIF o el ruido de la captura. Eso provocaba otra llamada a Gemini y, si Google
// respondía 429/503, la traducción buena se reemplazaba por la del OCR de Windows.
// Aquí se compara una miniatura de 32x32 en grises: si cambió menos del 3 %, es la misma página.
const FINGERPRINT_SIZE = 32;
const FINGERPRINT_PIXEL_DELTA = 24;
const FINGERPRINT_MAX_CHANGED = 0.03;

type PageFingerprint = { width: number; height: number; pixels: Uint8Array };

function pageFingerprint(canvas: HTMLCanvasElement): PageFingerprint | null {
  const small = document.createElement("canvas");
  small.width = FINGERPRINT_SIZE;
  small.height = FINGERPRINT_SIZE;
  const ctx = small.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(canvas, 0, 0, FINGERPRINT_SIZE, FINGERPRINT_SIZE);
  const data = ctx.getImageData(0, 0, FINGERPRINT_SIZE, FINGERPRINT_SIZE).data;
  const pixels = new Uint8Array(FINGERPRINT_SIZE * FINGERPRINT_SIZE);
  for (let i = 0; i < pixels.length; i += 1) {
    const p = i * 4;
    pixels[i] = ((data[p] ?? 0) * 299 + (data[p + 1] ?? 0) * 587 + (data[p + 2] ?? 0) * 114) / 1000;
  }
  return { width: canvas.width, height: canvas.height, pixels };
}

function isSamePage(previous: PageFingerprint | null, next: PageFingerprint | null): boolean {
  if (!previous || !next) return false;
  // Se compara la proporción, no el tamaño exacto: al congelar la pantalla la imagen
  // puede tener otra resolución pero sigue siendo la misma página.
  const previousRatio = previous.width / Math.max(1, previous.height);
  const nextRatio = next.width / Math.max(1, next.height);
  if (Math.abs(previousRatio - nextRatio) / Math.max(previousRatio, nextRatio) > 0.03) return false;
  let changed = 0;
  for (let i = 0; i < next.pixels.length; i += 1) {
    if (Math.abs((next.pixels[i] ?? 0) - (previous.pixels[i] ?? 0)) > FINGERPRINT_PIXEL_DELTA) changed += 1;
  }
  return changed / next.pixels.length < FINGERPRINT_MAX_CHANGED;
}

// Mensajes claros para el botón "Re-traducir".
function friendlyGeminiError(reason: string): string {
  if (reason === "no-key") return "Configura tu clave en Ajustes → Manga con IA (Gemini).";
  if (reason === "manga-off") return "Activa el modo manga.";
  if (/503|high demand/i.test(reason)) return "Gemini 3.5 Flash está saturado ahora mismo. Inténtalo en unos segundos.";
  if (/429/.test(reason)) return "Se alcanzó el límite de peticiones de Gemini. Espera un minuto.";
  if (/tiempo de espera/i.test(reason)) return "Gemini tardó demasiado en responder. Inténtalo de nuevo.";
  if (/^en pausa/i.test(reason)) return `Gemini está ${reason}.`;
  return reason;
}

function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function rectanglesOverlap(
  first: DesktopOcrLine["rect"],
  second: DesktopOcrLine["rect"],
): boolean {
  return first.x < second.x + second.width
    && first.x + first.width > second.x
    && first.y < second.y + second.height
    && first.y + first.height > second.y;
}

export function useScreenTranslation(
  videoRef: RefObject<HTMLVideoElement | null>,
  cropRef: RefObject<CropRect>,
  remoteFallbackAllowed = false,
  liveCanvasRef?: RefObject<HTMLCanvasElement | null>,
  translationMode: DesktopTranslationMode = "auto",
) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [detectedText, setDetectedText] = useState("");
  const [language, setLanguage] = useState("");
  const [status, setStatus] = useState("");
  const [isTranslated, setIsTranslated] = useState(false);
  const [translatedLines, setTranslatedLines] = useState<DesktopTranslatedLine[]>([]);
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 });
  const [diagnostics, setDiagnostics] = useState<OcrDiagnostic[]>([]);
  const [scanVersion, setScanVersion] = useState(0);
  const diagnosticIdRef = useRef(0);
  const sessionRef = useRef<Session | null>(null);
  const translationCacheRef = useRef(new Map<string, string>());
  const sourceLanguageCacheRef = useRef(new Map<string, string>());
  const targetLanguageCacheRef = useRef(new Map<string, string>());
  const runRef = useRef<() => Promise<void>>(async () => undefined);
  const lastSignatureRef = useRef<string>("");
  // Modo híbrido de Gemini: true = el próximo escaneo usa el modelo HD ("Re-traducir HD").
  const qualityRequestRef = useRef(false);
  // Miniatura de la página cuya traducción está en pantalla en modo manga (de Gemini o,
  // si Gemini falló al pulsar, del OCR de Windows). Mientras sea la misma página, no se toca.
  const geminiPageRef = useRef<PageFingerprint | null>(null);
  // Estado del botón "Re-traducir".
  const [retranslating, setRetranslating] = useState(false);
    // Aviso corto para el usuario: solo problemas importantes. Se oculta solo a los 6 s.
  const [notice, setNotice] = useState("");
  const noticeTimerRef = useRef<number | undefined>(undefined);
  const showNotice = useCallback((message: string) => {
    window.clearTimeout(noticeTimerRef.current);
    setNotice(message);
    if (message) noticeTimerRef.current = window.setTimeout(() => setNotice(""), 6000);
  }, []);
  const [retranslateError, setRetranslateError] = useState("");
  // true = el próximo escaneo lo pidió el usuario (puede gastar cuota de Gemini).
  const manualRequestRef = useRef(false);
  // Modo manga con Gemini: hay una página nueva esperando a que el usuario pulse "Traducir página".
  const [pendingPage, setPendingPage] = useState(false);
  // Modelo de Gemini que produjo la traducción visible ("" si vino de Windows OCR).
  const [geminiModel, setGeminiModel] = useState("");
  const [geminiTier, setGeminiTier] = useState<"fast" | "quality" | "">("");
  const candidateSignatureRef = useRef<string>("");
  const waitingSinceRef = useRef<number>(0);

  const appendDiagnostic = useCallback((entry: Omit<OcrDiagnostic, "id" | "time">) => {
    const diagnostic = {
      ...entry,
      id: ++diagnosticIdRef.current,
      time: new Date().toLocaleTimeString("es-ES"),
    };
    setDiagnostics((current) => [...current, diagnostic].slice(-10));
    return diagnostic.id;
  }, []);

  const updateDiagnostic = useCallback((id: number, patch: Partial<OcrDiagnostic>) => {
    setDiagnostics((current) => current.map((entry) => (
      entry.id === id ? { ...entry, ...patch } : entry
    )));
  }, []);

  const stop = useCallback((session: Session) => {
    session.active = false;
    if (sessionRef.current === session) sessionRef.current = null;
  }, []);

  const release = useCallback(() => {
    const session = sessionRef.current;
    if (session) stop(session);
  }, [stop]);
  useEffect(() => release, [release]);

  const run = useCallback(async () => {
    const session = sessionRef.current;
    const video = videoRef.current;
    if (!session?.active || session.busy || (!video && !liveCanvasRef)) return;

    const sourceCanvas = liveCanvasRef?.current ?? null;
    const canvasIsValid = !!sourceCanvas && sourceCanvas.width > 1 && sourceCanvas.height > 1;
    const diagnosticId = appendDiagnostic({
      canvas: sourceCanvas
        ? `Canvas: ${canvasIsValid ? "imagen válida" : "imagen inválida"} (${sourceCanvas.width} x ${sourceCanvas.height})`
        : "Canvas: no disponible",
      ocr: "Windows.Media.Ocr: esperando resultado",
      translation: "Traducción: pendiente",
    });

    session.busy = true;
    setBusy(true);
    setStatus("Escaneando área...");
    let recognizedText = "";
    let ocrStarted = false;
    let translationStarted = false;

    try {
      const image = liveCanvasRef
        ? canvasIsValid ? await snapshotCanvas(sourceCanvas) : null
        : video
          ? snapshotSelection(video, cropRef.current)
          : null;
      if (!image) {
        updateDiagnostic(diagnosticId, {
          ocr: "Windows.Media.Ocr: no ejecutado (canvas sin imagen válida)",
          translation: "Traducción: no solicitada",
        });
        setText("");
        setDetectedText("");
        setStatus("Escaneando área...");
        return;
      }
      const currentSignature = canvasSignature(image);
      const forceScan = session.rerunRequested;
      if (!forceScan && currentSignature && lastSignatureRef.current !== "") {
        if (currentSignature === lastSignatureRef.current) {
          updateDiagnostic(diagnosticId, {
            ocr: "Windows.Media.Ocr: omitido (sin cambios en el área)",
            translation: "Traducción: reutilizada desde caché/estado actual",
          });
          setStatus("");
          return;
        }
        // La imagen cambió: se espera a verla igual en dos lecturas seguidas (o 3 s como máximo).
        if (waitingSinceRef.current === 0) waitingSinceRef.current = Date.now();
        const isStable = currentSignature === candidateSignatureRef.current;
        const waitedTooLong = Date.now() - waitingSinceRef.current >= MAX_STABILITY_WAIT_MS;
        if (!isStable && !waitedTooLong) {
          candidateSignatureRef.current = currentSignature;
          updateDiagnostic(diagnosticId, {
            ocr: "Windows.Media.Ocr: en espera (la pantalla está cambiando)",
            translation: "Traducción: pendiente",
          });
          return;
        }
      }
      candidateSignatureRef.current = currentSignature;
      waitingSinceRef.current = 0;
      lastSignatureRef.current = currentSignature;
      
      const dataUrl = image.toDataURL("image/png");
      const bridge = window.desktopBridge;
      if (!bridge) throw new Error("Windows.Media.Ocr solo está disponible en la aplicación Electron para Windows.");

      // ===== Modo Manga con Gemini: OCR + globos + traducción contextual en un solo paso =====
      // Si el modo manga está apagado, no hay clave, está en pausa o falla, se sigue con Windows OCR.
      let geminiNote = "";
      // Página que se queda "fijada" si Gemini falla al pulsar y se traduce con el OCR de Windows.
      let fallbackFingerprint: PageFingerprint | null = null;
      if (remoteFallbackAllowed && translationMode !== "offline" && typeof bridge.mangaGeminiTranslate === "function") {
        const wantQuality = qualityRequestRef.current;
        qualityRequestRef.current = false;
        const manual = manualRequestRef.current || wantQuality;
        manualRequestRef.current = false;
        const fingerprint = pageFingerprint(image);
        // Misma página que ya tradujo Gemini (solo cambió el cursor, un parpadeo...): se conserva.
        if (!manual && isSamePage(geminiPageRef.current, fingerprint)) {
          updateDiagnostic(diagnosticId, {
            ocr: "Gemini: omitido (misma página, solo cambios mínimos)",
            translation: "Traducción: se conserva la que está en pantalla",
          });
          setStatus("");
          return;
        }
        let gemini: DesktopMangaGeminiResult;
        try {
          if (manual) setStatus(wantQuality ? "Re-traduciendo con Gemini 3.5 Flash…" : "Leyendo globos con Gemini…");
          gemini = await bridge.mangaGeminiTranslate(dataUrl, { quality: wantQuality, manual });
        } catch (geminiError) {
          gemini = { handled: false, reason: errorText(geminiError) };
        }
        if (!session.active) return;
        // Si falla la re-traducción HD se conserva la traducción que ya está en pantalla.
        if (wantQuality && !gemini.handled) {
          const message = friendlyGeminiError(gemini.reason);
          setRetranslateError(message);
          setStatus(`No se pudo re-traducir: ${message}`);
            showNotice(`No se pudo re-traducir: ${message}`);
          updateDiagnostic(diagnosticId, {
            ocr: `Gemini HD falló: ${gemini.reason}`,
            translation: "Traducción: se conserva la que está en pantalla",
          });
          return;
        }
        // Página nueva en modo manga: no se gasta cuota hasta que el usuario pulse "Traducir página".
        if (!gemini.handled && gemini.reason === "needs-click") {
          geminiPageRef.current = null;
          setRetranslateError("");
          setTranslatedLines([]);
          setText("");
          setDetectedText("");
          setIsTranslated(false);
          setGeminiModel("");
          setGeminiTier("");
          setPendingPage(true);
          setStatus("Página nueva: pulsa “Traducir página” para traducirla con Gemini.");
          updateDiagnostic(diagnosticId, {
            ocr: "Gemini: en espera (página nueva, falta pulsar Traducir página)",
            translation: "Traducción: no solicitada",
          });
          return;
        }
        if (gemini.handled) {
          geminiPageRef.current = fingerprint;
          setPendingPage(false);
          setRetranslateError("");
          setGeminiModel(gemini.model);
          setGeminiTier(gemini.tier);
          const geminiLines = gemini.lines;
          const translatedText = geminiLines.map((line) => line.translatedText).join(" ");
          recognizedText = geminiLines.map((line) => line.text).join(" ");
          updateDiagnostic(diagnosticId, {
            ocr: `Gemini ${gemini.tier === "quality" ? "HD" : "rápido"} (${gemini.model}): ${geminiLines.length} globos ${JSON.stringify(geminiLines.map(({ text, rect }) => ({ text, rect })))}`,
            translation: `Traducción (Gemini): ${JSON.stringify(translatedText)}`,
          });
          setImageSize({ width: gemini.imageWidth, height: gemini.imageHeight });
          setLanguage(languageName(gemini.sourceLanguage));
          setDetectedText(recognizedText);
          if (geminiLines.length === 0) {
            setTranslatedLines([]);
            setText("");
            setStatus("Gemini no encontró globos con texto en esta área.");
              showNotice("No se encontró texto para traducir en esta área.");
            setIsTranslated(false);
            return;
          }
          setTranslatedLines(geminiLines);
            showNotice("");
          setText(translatedText);
          setStatus("");
          setIsTranslated(true);
          return;
        }
        if (gemini.reason === "no-key") {
          showNotice("Configura tu clave de Gemini en Ajustes para traducir manga con IA.");
        }
        if (gemini.reason !== "manga-off" && gemini.reason !== "no-key") {
          geminiNote = `Gemini no disponible (${gemini.reason}) → Windows.Media.Ocr. `;
          setStatus("Gemini no respondió; usando OCR de Windows…");
            showNotice("Gemini no está disponible ahora; se usó la traducción básica.");
          // La traducción del OCR queda fijada a esta página hasta que cambie de verdad.
          fallbackFingerprint = fingerprint;
        }
      }
      geminiPageRef.current = fallbackFingerprint;
      manualRequestRef.current = false;
      setPendingPage(false);
      setGeminiModel("");
      setGeminiTier("");

      ocrStarted = true;
      let ocrResult: DesktopOcrResult = await bridge.ocrImage(dataUrl);
      if (hasDarkOcrRegions(image)) {
        const invertedImage = createInvertedOcrCopy(image);
        if (invertedImage) {
          const invertedResult = await bridge.ocrImage(invertedImage.toDataURL("image/png"));
          const additionalLines = invertedResult.lines.filter((candidate) => (
            !ocrResult.lines.some((existing) => rectanglesOverlap(existing.rect, candidate.rect))
          ));
          ocrResult = { ...ocrResult, lines: [...ocrResult.lines, ...additionalLines] };
        }
      }
      updateDiagnostic(diagnosticId, {
        ocr: `${geminiNote}Texto crudo OCR: ${JSON.stringify(ocrResult.lines.map(({ text, rect }) => ({ text, rect })))}`,
      });
      if (!session.active) return;

      const ocrLines: DesktopOcrLine[] = ocrResult.lines.flatMap((line) => {
        if (
          !line
          || typeof line.text !== "string"
          || !line.rect
          || ![line.rect.x, line.rect.y, line.rect.width, line.rect.height].every(Number.isFinite)
          || line.rect.width <= 0
          || line.rect.height <= 0
        ) return [];
        const cleanedText = normalizeOcrText(line.text);
        if (!cleanedText) return [];
        return [{ ...line, text: cleanedText }];
      });
      const lines = ocrLines.filter((line) => {
        if (line.rect.height < 10) return false;
        const characters = Array.from(line.text.replace(/\s/gu, ""));
        const letterCount = characters.filter((character) => /\p{L}/u.test(character)).length;
        const nonLetterRatio = (characters.length - letterCount) / Math.max(1, characters.length);
        return letterCount >= 3 && nonLetterRatio <= 0.3;
      });
      const recognized = normalizeOcrText(lines.map((line) => line.text).join(" "));
      recognizedText = recognized;
      if (!recognized || !/\p{L}/u.test(recognized)) {
        updateDiagnostic(diagnosticId, { translation: "Traducción: no solicitada (sin letras detectadas)" });
        setTranslatedLines([]);
        setDetectedText("");
        setText("");
        setLanguage("");
        setStatus("Escaneando área...");
        setIsTranslated(false);
        return;
      }

      setDetectedText(recognized);
      const sourceLanguage = guessSourceLanguage(recognized);
      setLanguage(sourceLanguage === "und" ? "Detección automática" : languageName(sourceLanguage));

      if (!remoteFallbackAllowed) {
        updateDiagnostic(diagnosticId, { translation: "Traducción: no solicitada (traducción online desactivada)" });
        setText(recognized);
        setTranslatedLines([]);
        setStatus("Activa la traducción online para traducir el texto detectado.");
          showNotice("Activa la traducción online para traducir el texto.");
        setIsTranslated(false);
        return;
      }

    const skippedLines: string[] = [];
    const pendingLines = [...new Set(lines
      .map((line) => line.text)
      .filter((lineText) => {
        if (translationCacheRef.current.has(lineText)) return false;
        const trimmed = lineText.trim();
        const letterCount = (trimmed.match(/\p{L}/gu) ?? []).length;
        const isAlreadySpanish = false;
        if (!trimmed || letterCount < 2 || isAlreadySpanish) {
          skippedLines.push(lineText);
          return false;
        }
        return true;
      }))];

    for (const skipped of skippedLines) {
      translationCacheRef.current.set(skipped, skipped);
      sourceLanguageCacheRef.current.set(skipped, sourceLanguage === "und" ? "es" : sourceLanguage);
      targetLanguageCacheRef.current.set(skipped, "es");
    }
      if (pendingLines.length > 0) {
        setStatus("Traduciendo texto detectado…");
        translationStarted = true;
        const translated = await bridge.translateLines(pendingLines, sourceLanguage, translationMode);
        if (translated.length !== pendingLines.length) {
          throw new Error("El servicio de traducción devolvió un número de líneas diferente al detectado.");
        }
        pendingLines.forEach((lineText, index) => {
          const result = translated[index];
          if (
            !result
            || typeof result.translatedText !== "string"
            || typeof result.sourceLanguage !== "string"
            || typeof result.targetLanguage !== "string"
            || !result.translatedText.trim()
          ) throw new Error("El servicio de traducción devolvió una línea vacía o inválida.");
          translationCacheRef.current.set(lineText, result.translatedText);
          sourceLanguageCacheRef.current.set(lineText, result.sourceLanguage);
          targetLanguageCacheRef.current.set(lineText, result.targetLanguage);
        });
        while (translationCacheRef.current.size > 1000) {
          const oldest = translationCacheRef.current.keys().next().value;
          if (oldest === undefined) break;
          translationCacheRef.current.delete(oldest);
          sourceLanguageCacheRef.current.delete(oldest);
          targetLanguageCacheRef.current.delete(oldest);
        }
      }

      const resultLines: DesktopTranslatedLine[] = lines.flatMap((line) => {
        const translatedText = translationCacheRef.current.get(line.text);
        const sourceLanguage = sourceLanguageCacheRef.current.get(line.text);
        const targetLanguage = targetLanguageCacheRef.current.get(line.text);
        return translatedText && targetLanguage !== sourceLanguage ? [{ ...line, translatedText }] : [];
      });
      const translatedText = resultLines.map((line) => line.translatedText).join(" ");
      updateDiagnostic(diagnosticId, { translation: `Traducción: ${JSON.stringify(translatedText)}` });
      if (!session.active) return;
      setImageSize({ width: ocrResult.imageWidth, height: ocrResult.imageHeight });
      if (resultLines.length === 0) {
        setTranslatedLines([]);
        setText(recognized);
        setStatus("Texto original conservado: ya está en español o no requiere traducción.");
        setIsTranslated(false);
        return;
      }

      setTranslatedLines(resultLines);
        showNotice("");
      setText(translatedText);
      setStatus("");
      setIsTranslated(resultLines.length > 0);
    } catch (error) {
      const message = errorText(error);
      // Si algo falló (por ejemplo un 429 de Google), se vuelve a intentar a los 5 segundos.
      window.setTimeout(() => { lastSignatureRef.current = ""; }, 5000);
      if (session.active) {
        if (!ocrStarted) {
          updateDiagnostic(diagnosticId, {
            ocr: `Preparación de imagen OCR catch (err): ${message}`,
            translation: "Traducción: no solicitada",
          });
        } else if (!translationStarted) {
          updateDiagnostic(diagnosticId, {
            ocr: `Windows.Media.Ocr catch (err): ${message}`,
            translation: "Traducción: no solicitada",
          });
        } else {
          updateDiagnostic(diagnosticId, { translation: `IPC de traducción catch (err): ${message}` });
        }
        if (recognizedText) {
          setDetectedText(recognizedText);
        }
        setStatus(message);
          showNotice("No se pudo traducir. Revisa tu conexión e inténtalo de nuevo.");
      }
    } finally {
      session.busy = false;
      // Si ya no queda una re-traducción pendiente, el botón vuelve a su estado normal.
      if (!qualityRequestRef.current) setRetranslating(false);
      if (session.active) {
        setBusy(false);
        if (session.rerunRequested) {
          session.rerunRequested = false;
          window.setTimeout(() => { void runRef.current(); }, 0);
        } else {
          setScanVersion((version) => version + 1);
        }
      }
    }
  }, [videoRef, cropRef, liveCanvasRef, remoteFallbackAllowed, translationMode, appendDiagnostic, updateDiagnostic]);
  runRef.current = run;

  // Al activar o cambiar el modo manga se vuelve a escanear aunque la pantalla no cambie.
  useEffect(() => {
    const rescan = () => {
      lastSignatureRef.current = "";
      geminiPageRef.current = null;
      setPendingPage(false);
      translationCacheRef.current.clear();
      sourceLanguageCacheRef.current.clear();
      targetLanguageCacheRef.current.clear();
      if (sessionRef.current?.active) void runRef.current();
    };
    window.addEventListener("seelens:manga-changed", rescan);
    return () => window.removeEventListener("seelens:manga-changed", rescan);
  }, []);

  useEffect(() => {
    lastSignatureRef.current = "";
    sourceLanguageCacheRef.current.clear();
    targetLanguageCacheRef.current.clear();
    if (sessionRef.current?.active) void runRef.current();
  }, [translationMode, remoteFallbackAllowed]);

  const toggle = useCallback((on: boolean) => {
    release();
    lastSignatureRef.current = "";
    setEnabled(on);
    setText("");
    setDetectedText("");
    setLanguage("");
    setIsTranslated(false);
    setTranslatedLines([]);
    setImageSize({ width: 0, height: 0 });
    setGeminiModel("");
    setGeminiTier("");
    qualityRequestRef.current = false;
    geminiPageRef.current = null;
    setPendingPage(false);
    // Encender el interruptor cuenta como "pulsar traducir": la primera página se traduce ya.
    manualRequestRef.current = on;
    setBusy(false);
    setDiagnostics([]);
    if (!on) {
      setStatus("");
      return;
    }

    const session: Session = {
      active: true,
      busy: false,
      rerunRequested: false,
    };
    sessionRef.current = session;
    setStatus("OCR nativo de Windows listo.");
    void run();
  }, [release, run]);

    const translateNow = useCallback(() => {
    lastSignatureRef.current = "";
    const session = sessionRef.current;
    if (session?.busy) {
      session.rerunRequested = true;
      return;
    }
    void run();
  }, [run]);
  // "Traducir página": traduce la página actual con Gemini Flash-Lite (una sola llamada).
  const translatePage = useCallback(() => {
    manualRequestRef.current = true;
    lastSignatureRef.current = "";
    const session = sessionRef.current;
    if (session?.busy) {
      session.rerunRequested = true;
      return;
    }
    void run();
  }, [run]);

  // "Re-traducir": vuelve a enviar la página actual al modelo de calidad.
  const retranslateHard = useCallback(() => {
    const session = sessionRef.current;
    if (!session?.active) {
      setRetranslateError("Activa “Traducir manga” primero.");
      return;
    }
    qualityRequestRef.current = true;
    setRetranslating(true);
    setRetranslateError("");
    lastSignatureRef.current = "";
    if (session?.busy) {
      session.rerunRequested = true;
      return;
    }
    void run();
  }, [run]);
    const clearOverlays = useCallback(() => {
    lastSignatureRef.current = "";
    setTranslatedLines([]);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => { void run(); }, OCR_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [enabled, run]);

  return {
    enabled,
    busy,
    text,
    detectedText,
    language,
    status,
    notice,
    isTranslated,
    translatedLines,
    imageSize,
    diagnostics,
    scanVersion,
    needsDownload: false,
    toggle,
    translateNow,
    retranslateHard,
    translatePage,
    pendingPage,
    retranslating,
    retranslateError,
    geminiModel,
    geminiTier,
    clearOverlays,
  };
}

