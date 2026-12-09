import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent, KeyboardEvent } from "react";
import { ArrowDownLeft, ArrowDownRight, ArrowUpLeft, ArrowUpRight, Check, Copy, Crosshair, Crop, Info, Languages, Maximize, Minimize, RectangleHorizontal, RectangleVertical, Square, X, ZoomIn, ZoomOut } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { INITIAL_CROP, cropZoom, fitRatio, moveCrop, outputSize, positionCrop, resizeCrop, sourceCrop, zoomCrop } from "./crop";
import type { Corner, CropRatio, CropRect } from "./crop";
import { useScreenTranslation } from "./useScreenTranslation";
import type { DesktopTranslatedLine, DesktopTranslationMode } from "@/types/desktop";

const ratios = [
  { value: "free", label: "Libre", icon: Crop },
  { value: "landscape", label: "16:9", icon: RectangleHorizontal },
  { value: "portrait", label: "9:16", icon: RectangleVertical },
  { value: "square", label: "1:1", icon: Square },
] as const;
const corners: Corner[] = ["nw", "ne", "sw", "se"];
const cornerLabels = { nw: "superior izquierda", ne: "superior derecha", sw: "inferior izquierda", se: "inferior derecha" };
const positions = [
  { value: "top-left", label: "Arriba-Izquierda", icon: ArrowUpLeft },
  { value: "center", label: "Centro", icon: Crosshair },
  { value: "top-right", label: "Arriba-Derecha", icon: ArrowUpRight },
  { value: "bottom-left", label: "Abajo-Izquierda", icon: ArrowDownLeft },
  { value: "bottom-right", label: "Abajo-Derecha", icon: ArrowDownRight },
] as const;

let measureContext: CanvasRenderingContext2D | null = null;

function measureTextWidth(text: string, fontSize: number): number {
  if (!measureContext) measureContext = document.createElement("canvas").getContext("2d");
  if (!measureContext) return text.length * fontSize * 0.55;
  measureContext.font = `600 ${fontSize}px "Segoe UI", sans-serif`;
  return measureContext.measureText(text).width;
}

function wrapText(text: string, fontSize: number, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const wrapped: string[] = [];
  let current = "";
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (!current || measureTextWidth(test, fontSize) <= maxWidth) {
      current = test;
    } else {
      wrapped.push(current);
      current = word;
    }
  }
  if (current) wrapped.push(current);
  return wrapped.length > 0 ? wrapped : [text];
}

// Por cada etiqueta calcula, en unidades de la imagen:
// - fontHeight: altura de texto típica de su fila (mediana), para que todas las etiquetas
//   de una misma fila tengan la misma letra aunque el OCR mida distinto por g, y, p, etc.
// - freeWidth: espacio libre hasta la etiqueta vecina de la derecha, para no pisarla.
function rowMetrics(lines: DesktopTranslatedLine[], line: DesktopTranslatedLine, imageWidth: number) {
  const centerY = line.rect.y + line.rect.height / 2;
  const sameRow = lines.filter((other) => Math.abs(other.rect.y + other.rect.height / 2 - centerY) <= line.rect.height * 0.6);
  const heights = sameRow.map((other) => other.rect.height).sort((first, second) => first - second);
  const fontHeight = heights[Math.floor(heights.length / 2)] ?? line.rect.height;
  const rightEdge = line.rect.x + line.rect.width;
  const nextLeft = sameRow
    .filter((other) => other !== line && other.rect.x >= rightEdge - 2)
    .reduce((min, other) => Math.min(min, other.rect.x), imageWidth);
  return { fontHeight, freeWidth: Math.max(line.rect.width, nextLeft - line.rect.x - 6) };
}

// Calcula tamaño de letra, ancho y líneas para que la traducción quepa SIN recortarse.
function fitTranslationLabel(text: string, boxWidth: number, boxHeight: number, maxWidth: number, fontHeight = boxHeight) {
  const padding = 8;
  const baseSize = Math.max(11, Math.min(48, Math.round(fontHeight * 0.8)));
  const minSize = Math.max(9, Math.round(baseSize * 0.65));
  const allowedWidth = Math.max(boxWidth, maxWidth);

  let size = baseSize;
  while (size > minSize && measureTextWidth(text, size) + padding > allowedWidth) size -= 1;

  let lines = [text];
  if (measureTextWidth(text, size) + padding > allowedWidth) {
    lines = wrapText(text, size, allowedWidth - padding).slice(0, 3);
  }
  const textWidth = Math.max(...lines.map((line) => measureTextWidth(line, size)));
  const width = Math.min(allowedWidth, Math.max(boxWidth, Math.ceil(textWidth + padding)));
  const lineStep = Math.round(size * 1.2);
  const height = Math.max(boxHeight, lines.length * lineStep + 4);
  return { fontSize: size, width, height, lineStep, lines };
}

// Color de fondo: se muestrea un anillo ALREDEDOR del texto (no encima de las letras)
// y se usa el color más frecuente, para que el parche no salga azulado/grisáceo.
function samplePatchColors(
  canvas: HTMLCanvasElement | null,
  rect: DesktopTranslatedLine["rect"],
  imageSize: { width: number; height: number },
) {
  const fallback = { backgroundColor: "rgba(15, 15, 18, 1)", color: "#FFFFFF" };
  if (!canvas || imageSize.width <= 0 || imageSize.height <= 0) return fallback;
  const context = canvas.getContext("2d");
  if (!context) return fallback;

  const scaleX = canvas.width / imageSize.width;
  const scaleY = canvas.height / imageSize.height;
  const x = Math.floor(rect.x * scaleX);
  const y = Math.floor(rect.y * scaleY);
  const width = Math.max(1, Math.ceil(rect.width * scaleX));
  const height = Math.max(1, Math.ceil(rect.height * scaleY));
  const margin = 3;
  const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));
  const strips = [
    { x: x - margin, y: y - margin, width: width + margin * 2, height: margin },
    { x: x - margin, y: y + height, width: width + margin * 2, height: margin },
    { x: x - margin, y, width: margin, height },
    { x: x + width, y, width: margin, height },
  ];

  const buckets = new Map<number, { count: number; red: number; green: number; blue: number }>();
  let total = 0;
  for (const strip of strips) {
    const sx = clamp(strip.x, canvas.width - 1);
    const sy = clamp(strip.y, canvas.height - 1);
    const sw = Math.min(canvas.width - sx, strip.width - (sx - strip.x));
    const sh = Math.min(canvas.height - sy, strip.height - (sy - strip.y));
    if (sw < 1 || sh < 1) continue;
    const pixels = context.getImageData(sx, sy, sw, sh).data;
    for (let index = 0; index < pixels.length; index += 4) {
      if ((pixels[index + 3] ?? 0) < 10) continue;
      const red = pixels[index] ?? 0;
      const green = pixels[index + 1] ?? 0;
      const blue = pixels[index + 2] ?? 0;
      const key = ((red >> 4) << 8) | ((green >> 4) << 4) | (blue >> 4);
      const bucket = buckets.get(key) ?? { count: 0, red: 0, green: 0, blue: 0 };
      bucket.count += 1;
      bucket.red += red;
      bucket.green += green;
      bucket.blue += blue;
      buckets.set(key, bucket);
      total += 1;
    }
  }
  if (total === 0) return fallback;

  let best: { count: number; red: number; green: number; blue: number } | null = null;
  for (const bucket of buckets.values()) {
    if (!best || bucket.count > best.count) best = bucket;
  }
  if (!best) return fallback;
  const averageRed = Math.round(best.red / best.count);
  const averageGreen = Math.round(best.green / best.count);
  const averageBlue = Math.round(best.blue / best.count);
  const luminance = 0.2126 * averageRed + 0.7152 * averageGreen + 0.0722 * averageBlue;
  return {
    backgroundColor: `rgba(${averageRed}, ${averageGreen}, ${averageBlue}, 1)`,
    color: luminance > 145 ? "#111111" : "#FFFFFF",
  };
}
function isBlockLine(line: DesktopTranslatedLine): boolean {
  return (line as DesktopTranslatedLine & { block?: boolean }).block === true;
}

// Globo de manga: la traducción ocupa un recuadro centrado sobre el texto original,
// más ancho que él (el español es más largo), y se cubre todo el texto original.
function fitBlockLabel(
  text: string,
  rect: { x: number; y: number; width: number; height: number },
  bounds: { width: number; height: number },
) {
  const padding = 6;
  const areaWidth = Math.min(bounds.width, Math.max(rect.width * 1.4, 110));
  const areaHeight = Math.max(rect.height, 48);
  let size = 22;
  let lines = wrapText(text, size, areaWidth - padding * 2);
  while (size > 10 && lines.length * Math.round(size * 1.2) + padding * 2 > areaHeight) {
    size -= 1;
    lines = wrapText(text, size, areaWidth - padding * 2);
  }
  const lineStep = Math.round(size * 1.2);
  const textWidth = Math.min(areaWidth, Math.ceil(Math.max(...lines.map((line) => measureTextWidth(line, size)))) + padding * 2);
  const textHeight = lines.length * lineStep + padding * 2;
  const textX = Math.max(0, Math.min(bounds.width - textWidth, rect.x + rect.width / 2 - textWidth / 2));
  const textY = Math.max(0, Math.min(bounds.height - textHeight, rect.y + rect.height / 2 - textHeight / 2));
  const coverLeft = Math.min(rect.x - 3, textX);
  const coverTop = Math.min(rect.y - 3, textY);
  const coverRight = Math.max(rect.x + rect.width + 3, textX + textWidth);
  const coverBottom = Math.max(rect.y + rect.height + 3, textY + textHeight);
  return {
    fontSize: size,
    lineStep,
    padding,
    lines,
    text: { x: textX, y: textY, width: textWidth, height: textHeight },
    cover: { x: coverLeft, y: coverTop, width: coverRight - coverLeft, height: coverBottom - coverTop },
  };
}
function drawRecordingTranslations(
  context: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  cleanCanvas: HTMLCanvasElement,
  lines: DesktopTranslatedLine[],
  imageSize: { width: number; height: number },
) {
  if (imageSize.width <= 0 || imageSize.height <= 0) return;
  for (const line of lines) {
    const x = line.rect.x / imageSize.width * canvas.width;
    const y = line.rect.y / imageSize.height * canvas.height;
    const width = line.rect.width / imageSize.width * canvas.width;
    const height = line.rect.height / imageSize.height * canvas.height;
    if (width <= 0 || height <= 0) continue;

    if (isBlockLine(line)) {
      const block = fitBlockLabel(line.translatedText, { x, y, width, height }, { width: canvas.width, height: canvas.height });
      const blockColors = samplePatchColors(cleanCanvas, line.rect, imageSize);
      context.fillStyle = blockColors.backgroundColor;
      context.fillRect(block.cover.x, block.cover.y, block.cover.width, block.cover.height);
      context.fillStyle = blockColors.color;
      context.font = `600 ${block.fontSize}px "Segoe UI", sans-serif`;
      context.textBaseline = "middle";
      context.textAlign = "center";
      block.lines.forEach((text, index) => {
        context.fillText(text, block.text.x + block.text.width / 2, block.text.y + block.padding + block.lineStep * (index + 0.5));
      });
      context.textAlign = "left";
      continue;
    }

    const metrics = rowMetrics(lines, line, imageSize.width);
    const fit = fitTranslationLabel(
      line.translatedText,
      width,
      height,
      metrics.freeWidth / imageSize.width * canvas.width,
      metrics.fontHeight / imageSize.height * canvas.height,
    );
    const colors = samplePatchColors(cleanCanvas, line.rect, imageSize);
    context.fillStyle = colors.backgroundColor;
    context.fillRect(x - 1, y - 1, fit.width + 2, fit.height + 2);
    context.fillStyle = colors.color;
    context.font = `600 ${fit.fontSize}px "Segoe UI", sans-serif`;
    context.textBaseline = "middle";
    fit.lines.forEach((txt, idx) => {
      const lineCenterY = y + (fit.height / (fit.lines.length + 1)) * (idx + 1);
      context.fillText(txt, x + 4, lineCenterY);
    });
  }
}

export function AreaSelector({ stream, quality, onReady, expanded, onToggleExpanded, desktopTranslationEnabled, recordWithTranslation = false, translationMode = "auto", frozenImageUrl = null }: {
  stream: MediaStream | null;
  quality: number;
  onReady: (capture: (() => MediaStream) | null) => void;
  expanded: boolean;
  onToggleExpanded: () => void;
  desktopTranslationEnabled?: boolean;
  recordWithTranslation?: boolean;
  translationMode?: DesktopTranslationMode;
  frozenImageUrl?: string | null;

}) {
  const desktopMode = typeof window !== "undefined" && !!window.desktopBridge;
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const recordingCanvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const translationPanelRef = useRef<HTMLDivElement>(null);
  const cropRef = useRef<CropRect>(INITIAL_CROP);
  const [rect, setRect] = useState(INITIAL_CROP);
  const [ratio, setRatio] = useState<CropRatio>("free");
  const [dimensions, setDimensions] = useState({ width: 16, height: 9 });
  const remoteFallbackAllowed = desktopMode;
  const dragRef = useRef<{ x: number; y: number; rect: CropRect; corner: Corner | null } | null>(null);
  const translation = useScreenTranslation(
    videoRef,
    cropRef,
    remoteFallbackAllowed,
    desktopMode ? canvasRef : undefined,
    translationMode,
  );
  const recordingOptionsRef = useRef({
    includeTranslations: recordWithTranslation,
    translationEnabled: translation.enabled,
    lines: translation.translatedLines,
    imageSize: translation.imageSize,
  });
  recordingOptionsRef.current = {
    includeTranslations: recordWithTranslation,
    translationEnabled: translation.enabled,
    lines: translation.translatedLines,
    imageSize: translation.imageSize,
  };
  const [copied, setCopied] = useState(false);
  const [diagnosticsVisible, setDiagnosticsVisible] = useState(false);
  const [desktopPanelTop, setDesktopPanelTop] = useState<number | null>(null);
  const [liveCaptureStatus, setLiveCaptureStatus] = useState("Iniciando visor en vivo…");
  const showDesktopTranslationPanel = !desktopMode
    || !translation.enabled
    || translation.translatedLines.length === 0;
  const update = (next: CropRect) => { cropRef.current = next; setRect(next); };
  useEffect(() => { setCopied(false); }, [translation.text]);

  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!desktopMode || !bridge) return;
    return bridge.onWindowInteraction((moving) => {
      if (!moving) translation.translateNow();
    });
  }, [desktopMode, translation.translateNow]);

  useEffect(() => {
    if (desktopMode && desktopTranslationEnabled !== undefined && translation.enabled !== desktopTranslationEnabled) {
      translation.toggle(desktopTranslationEnabled);
    }
  }, [desktopMode, desktopTranslationEnabled, translation.enabled, translation.toggle]);
  useEffect(() => {
    if (!frozenImageUrl) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const img = new Image();
    img.onload = () => {
      canvas.width = img.naturalWidth || canvas.width || 1280;
      canvas.height = img.naturalHeight || canvas.height || 720;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      }
    };
    img.src = frozenImageUrl;
  }, [frozenImageUrl]);

  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!desktopMode || !bridge || frozenImageUrl) return;
    let active = true;
    let decoding = false;
    let frameReceived = false;
    let animationFrame: number | null = null;
    let pendingBitmap: ImageBitmap | null = null;
    const timeout = window.setTimeout(() => {
      if (active && !frameReceived) {
        setLiveCaptureStatus("No se pudo iniciar el visor de pantalla.");
      }
    }, 5000);
    let captureReady = false;
    const drawRecordingFrame = () => {
      const source = canvasRef.current;
      const target = recordingCanvasRef.current;
      if (!source || !target || source.width < 2 || source.height < 2) return;
      if (target.width !== source.width || target.height !== source.height) {
        target.width = source.width;
        target.height = source.height;
      }
      const context = target.getContext("2d");
      if (!context) throw new Error("No se pudo preparar el canvas de grabación.");
      context.clearRect(0, 0, target.width, target.height);
      context.drawImage(source, 0, 0, target.width, target.height);

      const options = recordingOptionsRef.current;
      if (options.includeTranslations && options.translationEnabled && options.lines.length > 0) {
        drawRecordingTranslations(context, target, source, options.lines, options.imageSize);
      }
      if (!captureReady) {
        captureReady = true;
        onReady(() => {
          const recordingCanvas = recordingCanvasRef.current;
          if (!recordingCanvas || typeof recordingCanvas.captureStream !== "function") {
            throw new Error("Canvas capture unavailable");
          }
          return recordingCanvas.captureStream(30);
        });
      }
    };
    let lastRecordingDraw = 0;
    const drawFrame = (now: number) => {
      if (!active) return;
      const bitmap = pendingBitmap;
      pendingBitmap = null;
      if (bitmap) {
        try {
          const canvas = canvasRef.current;
          const context = canvas?.getContext("2d");
          if (!canvas || !context) throw new Error("No se pudo dibujar el visor de pantalla.");
          if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
          }
          context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          if (!frameReceived) {
            frameReceived = true;
            setLiveCaptureStatus("");
            window.clearTimeout(timeout);
          }
        } catch (error) {
          console.error("No se pudo procesar un fotograma del visor:", error);
          setLiveCaptureStatus("No se pudo procesar la imagen de pantalla.");
        } finally {
          bitmap.close();
        }
      }
        if (now - lastRecordingDraw >= 33) {
        lastRecordingDraw = now;
        try {
          drawRecordingFrame();
        } catch (error) {
          console.error("No se pudo componer un fotograma de grabación:", error);
          setLiveCaptureStatus("No se pudo preparar el canvas de grabación.");
        }
      }
      animationFrame = window.requestAnimationFrame(drawFrame);
    };
    animationFrame = window.requestAnimationFrame(drawFrame);
    const unsubscribeFrame = bridge.onLiveFrame(async (frame) => {
      if (!active || decoding) return;
      decoding = true;
      let bitmap: ImageBitmap | undefined;
      try {
        const bytes = new Uint8Array(frame.byteLength);
        bytes.set(frame);
        bitmap = await createImageBitmap(new Blob([bytes.buffer], { type: "image/jpeg" }));
        if (!active) return;
        pendingBitmap?.close();
        pendingBitmap = bitmap;
        bitmap = undefined;
      } catch (error) {
        console.error("No se pudo procesar un fotograma del visor:", error);
        if (active) setLiveCaptureStatus("No se pudo procesar la imagen de pantalla.");
      } finally {
        bitmap?.close();
        decoding = false;
      }
    });
    void bridge.startLiveCapture().then((started) => {
      if (active && !started) {
        window.clearTimeout(timeout);
        setLiveCaptureStatus("La vista en vivo requiere Windows 10 versión 2004 o posterior.");
      }
    }).catch((error: unknown) => {
      console.error("No se pudo iniciar la captura en vivo:", error);
      if (active) {
        window.clearTimeout(timeout);
        setLiveCaptureStatus("No se pudo iniciar el visor de pantalla.");
      }
    });
    return () => {
      active = false;
      window.clearTimeout(timeout);
      if (animationFrame !== null) window.cancelAnimationFrame(animationFrame);
      pendingBitmap?.close();
      unsubscribeFrame();
      onReady(null);
    };
  }, [desktopMode, onReady, frozenImageUrl]);

  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!desktopMode || !bridge) return;
    const updatePanelBounds = () => {
      const panel = translationPanelRef.current;
      if (!translation.enabled || !showDesktopTranslationPanel || !panel) {
        setDesktopPanelTop(null);
        bridge.setTranslationPanelBounds(null);
        return;
      }
      const bounds = panel.getBoundingClientRect();
      setDesktopPanelTop(bounds.top);
      bridge.setTranslationPanelBounds({
        x: bounds.left,
        y: bounds.top,
        width: bounds.width,
        height: bounds.height,
      });
    };
    const observer = new ResizeObserver(updatePanelBounds);
    if (translation.enabled && showDesktopTranslationPanel && translationPanelRef.current) {
      observer.observe(translationPanelRef.current);
    }
    window.addEventListener("resize", updatePanelBounds);
    updatePanelBounds();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updatePanelBounds);
      bridge.setTranslationPanelBounds(null);
    };
  }, [desktopMode, showDesktopTranslationPanel, translation.enabled]);

  const copyTranslation = async () => {
    if (!translation.text) return;
    try {
      await navigator.clipboard.writeText(translation.text);
      setCopied(true);
    } catch {
      toast.error("No se pudo copiar la traducción.");
    }
  };

  const draw = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!video || !canvas || !ctx || video.readyState < 2 || !video.videoWidth) return;
    const source = sourceCrop(cropRef.current, video.videoWidth, video.videoHeight);
    const scale = Math.min(canvas.width / source.width, canvas.height / source.height);
    const width = source.width * scale;
    const height = source.height * scale;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(video, source.x, source.y, source.width, source.height,
      (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
  }, []);

  useEffect(() => {
    if (desktopMode) return;
    const video = videoRef.current;
    if (!video || !stream) {
      onReady(null);
      return;
    }
    video.srcObject = stream;
    void video.play().catch(() => undefined);
    const timer = window.setInterval(draw, 1000 / 30);
    return () => { clearInterval(timer); onReady(null); video.srcObject = null; };
  }, [desktopMode, stream, draw, onReady]);

  const syncCanvasSize = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video?.videoWidth || !canvas) return;
    const size = outputSize(cropRef.current, video.videoWidth, video.videoHeight, quality);
    if (canvas.width !== size.width || canvas.height !== size.height) {
      canvas.width = size.width;
      canvas.height = size.height;
    }
    draw();
  }, [draw, quality]);

  const ready = () => {
    const video = videoRef.current;
    if (!video?.videoWidth) return;
    setDimensions({ width: video.videoWidth, height: video.videoHeight });
    onReady(() => {
      const canvas = canvasRef.current;
      if (!canvas || typeof canvas.captureStream !== "function") throw new Error("Canvas capture unavailable");
      syncCanvasSize();
      return canvas.captureStream(30);
    });
  };

  const down = (event: PointerEvent<HTMLElement>, corner: Corner | null) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { x: event.clientX, y: event.clientY, rect: cropRef.current, corner };
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    const bounds = stageRef.current?.getBoundingClientRect();
    if (!drag || !bounds?.width || !bounds.height) return;
    const dx = (event.clientX - drag.x) / bounds.width;
    const dy = (event.clientY - drag.y) / bounds.height;
    update(drag.corner ? resizeCrop(drag.rect, drag.corner, dx, dy, ratio, dimensions.width, dimensions.height) : moveCrop(drag.rect, dx, dy));
  };
  const keyboard = (event: KeyboardEvent<HTMLElement>, corner: Corner | null) => {
    const step = event.shiftKey ? 0.025 : 0.005;
    const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    if (!dx && !dy) return;
    event.preventDefault();
    event.stopPropagation();
    update(corner ? resizeCrop(cropRef.current, corner, dx, dy, ratio, dimensions.width, dimensions.height) : moveCrop(cropRef.current, dx, dy));
  };
  const pixels = sourceCrop(rect, dimensions.width, dimensions.height);
  const zoom = cropZoom(rect);
  const detectedWords = translation.detectedText.trim().split(/\s+/).filter(Boolean);
  const detectedPreview = detectedWords.slice(0, 12).join(" ");
  const diagnosticsContent = (
    <div className="desktop-diagnostics-list">
      {translation.diagnostics.length > 0
        ? translation.diagnostics.slice().reverse().map((diagnostic) => (
          <div key={diagnostic.id} className="border-b border-border/50 pb-2">
            <p className="text-[10px] font-medium">{diagnostic.time} · {diagnostic.canvas}</p>
            <pre className="whitespace-pre-wrap break-words text-[10px] leading-snug">
              {diagnostic.ocr}
              {"\n"}
              {diagnostic.translation}
            </pre>
          </div>
        ))
        : <p className="text-[10px] text-muted-foreground">Esperando el primer ciclo OCR…</p>}
    </div>
  );

  return (
    <section aria-label="Área de grabación" className={desktopMode ? "desktop-capture-layer" : "mt-6 w-full min-w-0"}>
      {!desktopMode && (
        <>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 text-sm font-medium"><Crop className="size-4 text-primary" /> Área seleccionada</h2>
            <div className="flex items-center gap-3">
              <span className="font-mono text-xs tabular-nums text-muted-foreground">{Math.round(pixels.width)} × {Math.round(pixels.height)} px</span>
              <Button variant="outline" size="icon" onClick={onToggleExpanded} aria-label={expanded ? "Salir de pantalla completa" : "Expandir a pantalla completa"} title={expanded ? "Salir de pantalla completa" : "Expandir a pantalla completa"} aria-pressed={expanded}>
                {expanded ? <Minimize /> : <Maximize />}
              </Button>
            </div>
          </div>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Languages className="size-4" /></div>
              <div className="min-w-0">
                <p className="text-sm font-medium">Auto-traducción en vivo</p>
                <p className="text-xs text-muted-foreground">Lee el recuadro, detecta el idioma y muestra la traducción al español.</p>
              </div>
            </div>
            <Switch aria-label="Auto-traducción en vivo" checked={translation.enabled} onCheckedChange={translation.toggle} />
          </div>
          <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Proporción del recuadro">
            {ratios.map(({ value, label, icon: Icon }) => (
              <Button key={value} size="sm" variant={ratio === value ? "default" : "outline"}
                aria-pressed={ratio === value} title={value === "portrait" ? "9:16 vertical para Shorts/Reels" : value === "landscape" ? "16:9 horizontal" : value === "square" ? "1:1 cuadrado" : "Proporción libre"}
                onClick={() => { setRatio(value); update(fitRatio(cropRef.current, value, dimensions.width, dimensions.height)); }}>
                <Icon />{label}{value === "portrait" && <span className="hidden sm:inline">Shorts/Reels</span>}
              </Button>
            ))}
          </div>
          <div ref={stageRef} className="relative isolate mx-auto w-full overflow-hidden rounded-lg border bg-muted" style={{ aspectRatio: `${dimensions.width} / ${dimensions.height}` }}>
            <video ref={videoRef} autoPlay muted playsInline onLoadedData={ready} onResize={ready} className="absolute inset-0 h-full w-full" />
            <div role="group" aria-label="Mover recuadro de selección" tabIndex={0}
              className="crop-selection absolute cursor-move touch-none border-2 border-primary focus-visible:outline-2 focus-visible:outline-ring"
              style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%` }}
              onPointerDown={(e) => down(e, null)} onPointerMove={move} onPointerUp={() => { dragRef.current = null; }} onPointerCancel={() => { dragRef.current = null; }} onKeyDown={(e) => keyboard(e, null)}>
              {corners.map((corner) => (
                <Button key={corner} size="icon" variant="default" aria-label={`Cambiar tamaño desde esquina ${cornerLabels[corner]}`} title={`Cambiar tamaño: ${cornerLabels[corner]}`}
                  className={`absolute z-40 size-6 touch-none rounded-sm border-2 border-primary-foreground ${corner.includes("n") ? "-top-2" : "-bottom-2"} ${corner.includes("w") ? "-left-2" : "-right-2"} ${corner === "nw" || corner === "se" ? "cursor-nwse-resize" : "cursor-nesw-resize"}`}
                  onPointerDown={(e) => down(e, corner)} onPointerMove={move} onPointerUp={(e) => { e.stopPropagation(); dragRef.current = null; }} onPointerCancel={() => { dragRef.current = null; }} onKeyDown={(e) => keyboard(e, corner)} />
              ))}
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-x-8 gap-y-5 border-b pb-5">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Posición del recuadro">
              {positions.map(({ value, label, icon: Icon }) => (
                <Button key={value} size="sm" variant="outline" title={label} onClick={() => update(positionCrop(cropRef.current, value))}>
                  <Icon />{label}
                </Button>
              ))}
            </div>
            <div className="w-full min-w-0 sm:max-w-xs">
              <div className="mb-3 flex items-center justify-between gap-3 text-xs">
                <label id="crop-zoom-label">Zoom del recuadro</label>
                <output className="font-mono tabular-nums text-muted-foreground">{zoom.toFixed(2)}×</output>
              </div>
              <div className="flex h-6 items-center gap-3">
                <ZoomOut className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <Slider aria-labelledby="crop-zoom-label" min={1} max={Math.max(10, zoom)} step={0.05} value={[zoom]} onValueChange={(values) => { const value = values[0]; if (value !== undefined) update(zoomCrop(cropRef.current, value)); }} />
                <ZoomIn className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </div>
            </div>
          </div>
        </>
      )}
      {desktopMode && (
        <canvas
          ref={canvasRef}
          width={0}
          height={0}
          className="desktop-live-canvas"
          style={{
            bottom: desktopPanelTop === null ? 6 : Math.max(6, window.innerHeight - desktopPanelTop),
          }}
          aria-label="Vista en vivo del área de pantalla detrás de la ventana"
        />
      )}
      {desktopMode && <canvas ref={recordingCanvasRef} width={0} height={0} hidden aria-hidden="true" />}
      {desktopMode && translation.enabled && (
        <div
          className="desktop-translation-overlay"
          style={{
            bottom: desktopPanelTop === null ? 6 : Math.max(6, window.innerHeight - desktopPanelTop),
          }}
          role="list"
          aria-label="Traducciones superpuestas sobre el visor"
        >
          {translation.translatedLines.map((line, index) => {
            const imageWidth = translation.imageSize.width;
            const imageHeight = translation.imageSize.height;
            const overlay = canvasRef.current?.getBoundingClientRect();
            const boxWidth = overlay?.width ?? window.innerWidth - 12;
            const boxHeight = overlay?.height ?? window.innerHeight - 54;
            const pixelHeight = imageHeight > 0 ? line.rect.height / imageHeight * boxHeight : 12;
            const lineWidth = imageWidth > 0 ? line.rect.width / imageWidth * boxWidth : 80;
            const lineLeft = imageWidth > 0 ? line.rect.x / imageWidth * boxWidth : 0;
            const lineTop = imageHeight > 0 ? line.rect.y / imageHeight * boxHeight : 0;
            const patchColors = samplePatchColors(canvasRef.current, line.rect, translation.imageSize);
                        if (isBlockLine(line)) {
              const block = fitBlockLabel(
                line.translatedText,
                { x: lineLeft, y: lineTop, width: lineWidth, height: pixelHeight },
                { width: boxWidth, height: boxHeight },
              );
              return (
                <span
                  key={`${Math.round(lineLeft)}-${Math.round(lineTop)}-${index}`}
                  className="desktop-translation-line"
                  role="listitem"
                  aria-label={`Traducción: ${line.translatedText}`}
                  title={line.text}
                  style={{
                    position: "absolute",
                    left: `${block.cover.x}px`,
                    top: `${block.cover.y}px`,
                    width: `${block.cover.width}px`,
                    height: `${block.cover.height}px`,
                    padding: 0,
                    borderRadius: "4px",
                    overflow: "visible",
                    backgroundColor: patchColors.backgroundColor,
                    color: patchColors.color,
                  }}
                >
                  <span
                    style={{
                      position: "absolute",
                      left: `${block.text.x - block.cover.x}px`,
                      top: `${block.text.y - block.cover.y + block.padding}px`,
                      width: `${block.text.width}px`,
                      textAlign: "center",
                      whiteSpace: "pre",
                      fontSize: `${block.fontSize}px`,
                      fontWeight: 600,
                      lineHeight: `${block.lineStep}px`,
                    }}
                  >
                    {block.lines.join("\n")}
                  </span>
                </span>
              );
            }

            const metrics = rowMetrics(translation.translatedLines, line, imageWidth);
            const fit = fitTranslationLabel(
              line.translatedText,
              lineWidth,
              pixelHeight,
              imageWidth > 0 ? metrics.freeWidth / imageWidth * boxWidth : lineWidth,
              imageHeight > 0 ? metrics.fontHeight / imageHeight * boxHeight : pixelHeight,
            );

            return (
              <span
                key={`${line.text}-${index}`}
                className="desktop-translation-line"
                role="listitem"
                aria-label={`Traducción: ${line.translatedText}`}
                title={line.text}
                style={{
                  left: `${lineLeft - 1}px`,
                  top: `${lineTop - 1}px`,
                  width: `${fit.width + 2}px`,
                  minHeight: `${fit.height + 2}px`,
                  boxSizing: "border-box",
                  display: "block",
                  fontSize: `${fit.fontSize}px`,
                  fontWeight: 600,
                  padding: "0 4px",
                  borderRadius: "2px",
                  overflow: "visible",
                  whiteSpace: "pre",
                  lineHeight: `${fit.lineStep}px`,
                  backgroundColor: patchColors.backgroundColor,
                  color: patchColors.color,
                }}
              >
                {fit.lines.join("\n")}
              </span>
            );
          })}
        </div>
      )}
      {desktopMode && translation.enabled && translation.translatedLines.length > 0 && (
        <>
          <Button
            type="button"
            size="icon"
            variant="secondary"
            className="desktop-diagnostics-toggle electron-interactive"
            onClick={() => setDiagnosticsVisible((visible) => !visible)}
            aria-label={diagnosticsVisible ? "Ocultar diagnóstico" : "Mostrar diagnóstico"}
            title={diagnosticsVisible ? "Ocultar diagnóstico" : "Info / Diagnóstico"}
          >
            <Info />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="desktop-translation-copy electron-interactive"
            onClick={() => void copyTranslation()}
            aria-label={copied ? "Traducción copiada" : "Copiar texto traducido"}
            title={copied ? "Copiado" : "Copiar todo el texto traducido"}
          >
            {copied ? <Check /> : <Copy />}
          </Button>
        </>
      )}
      {desktopMode && translation.enabled && translation.translatedLines.length > 0 && diagnosticsVisible && (
        <div className="desktop-diagnostics-popover electron-interactive" role="region" aria-label="Diagnóstico técnico">
          <div className="mb-2 flex items-center justify-between gap-3">
            <p className="text-xs font-medium">Diagnóstico · últimos 10 ciclos</p>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              onClick={() => setDiagnosticsVisible(false)}
              aria-label="Cerrar diagnóstico"
              title="Cerrar diagnóstico"
            >
              <X />
            </Button>
          </div>
          {diagnosticsContent}
        </div>
      )}
      {desktopMode && liveCaptureStatus && <p className="desktop-live-status">{liveCaptureStatus}</p>}
      {translation.enabled && showDesktopTranslationPanel && (
        <div
          ref={desktopMode ? translationPanelRef : undefined}
          role="region"
          aria-live="polite"
          aria-label={translation.isTranslated ? "Traducción al español" : "Texto detectado"}
          className={`rounded-xl border border-primary/30 p-3 ${desktopMode
            ? "desktop-translation-panel electron-interactive bg-transparent"
            : "relative z-30 mx-auto -mt-20 w-[min(100%,24rem)] bg-background/70 shadow-lg backdrop-blur-md"}`}
        >
          <div className="flex items-start justify-between gap-3">
            <p className="text-xs font-medium text-muted-foreground">
              {translation.detectedText
                ? `Detectado: ${detectedPreview}${detectedWords.length > 12 ? "…" : ""}`
                : translation.status || "Esperando texto…"}
            </p>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className={desktopMode ? "electron-interactive" : undefined}
                onClick={() => setDiagnosticsVisible((visible) => !visible)}
                aria-label={diagnosticsVisible ? "Ocultar diagnóstico" : "Mostrar diagnóstico"}
                title={diagnosticsVisible ? "Ocultar diagnóstico" : "Info / Diagnóstico"}
              >
                <Info />
              </Button>
              <Button type="button" size="sm" variant={desktopMode ? "ghost" : "secondary"} onClick={() => void copyTranslation()} disabled={!translation.text} aria-label={translation.isTranslated ? "Copiar traducción" : "Copiar texto detectado"}>
                {copied ? <Check /> : <Copy />}{copied ? "Copiado" : translation.isTranslated ? "Copiar" : "Copiar texto"}
              </Button>
            </div>
          </div>
          <p className="mt-2 max-h-36 overflow-y-auto whitespace-pre-wrap text-sm leading-snug">
            {translation.isTranslated
              ? `Traducción: ${translation.text}`
              : translation.text || translation.status || "Apunta el recuadro a un texto…"}
          </p>
          {translation.text && translation.status && <p className="mt-2 text-xs text-muted-foreground">{translation.status}</p>}
          {translation.language && <p className="mt-2 text-xs text-muted-foreground">Idioma: {translation.language}</p>}
          {diagnosticsVisible && (
            <div className="mt-3 border-t border-border/70 pt-2">
              <p className="mb-2 text-xs font-medium">Diagnóstico · últimos 10 ciclos</p>
              {diagnosticsContent}
            </div>
          )}
          {translation.needsDownload && (
            <Button type="button" size="sm" className="mt-3" onClick={translation.translateNow}>Traducir ahora</Button>
          )}
          {desktopMode && (
            <div className="mt-3 border-t border-border/70 pt-2 text-right">
              <p className="text-[11px] text-muted-foreground" aria-live="polite">
                Motor: {translationMode === "offline"
                  ? "Offline (Local)"
                  : translationMode === "online" ? "Online" : "Automático"}
              </p>
            </div>
          )}
        </div>
      )}
      {!desktopMode && <canvas ref={canvasRef} hidden aria-hidden="true" />}
    </section>
  );
}