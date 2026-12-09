import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { CropRect } from "./crop";
import type {
  DesktopOcrLine,
  DesktopOcrResult,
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
        ocr: `Texto crudo OCR: ${JSON.stringify(ocrResult.lines.map(({ text, rect }) => ({ text, rect })))}`,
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
      }
    } finally {
      session.busy = false;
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
    isTranslated,
    translatedLines,
    imageSize,
    diagnostics,
    scanVersion,
    needsDownload: false,
    toggle,
    translateNow,
    clearOverlays,
  };
}
