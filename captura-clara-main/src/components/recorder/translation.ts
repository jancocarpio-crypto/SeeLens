import type { CropRect } from "./crop";
import { sourceCrop } from "./crop";

export const OCR_INTERVAL_MS = 700;

export type LocalDetector = {
  detect: (text: string) => Promise<{ detectedLanguage?: string; language?: string; confidence: number }[]>;
  destroy: () => void;
};

const WORD_LISTS: { language: string; words: string[] }[] = [
  { language: "es", words: ["el", "la", "los", "las", "que", "de", "en", "una", "por", "con", "para", "del", "como", "más", "está", "esto", "es", "porque", "también", "hay"] },
  { language: "en", words: ["the", "and", "is", "that", "for", "with", "on", "this", "you", "are", "not", "from", "your", "have", "was"] },
  { language: "fr", words: ["le", "les", "des", "est", "dans", "pour", "pas", "avec", "sur", "qui", "une", "que", "aux", "elle", "nous"] },
  { language: "de", words: ["der", "die", "und", "nicht", "ein", "eine", "mit", "auf", "für", "von", "ist", "den", "das", "dem", "sich"] },
  { language: "it", words: ["il", "lo", "non", "per", "una", "con", "del", "della", "sono", "che", "gli", "nel", "nella", "questo", "anche"] },
  { language: "pt", words: ["não", "uma", "para", "com", "por", "como", "mais", "dos", "das", "você", "também", "está", "ao", "pela", "seu"] },
];

export function ocrCanvasSize(width: number, height: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  const baseScale = longest < 480
    ? Math.min(3, 480 / Math.max(longest, 1))
    : longest > 1600 ? 1600 / longest : 1;
  const scale = baseScale * (Math.min(width, height) < 900 ? 1.5 : 1);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function hasDarkOcrBackground(image: Pick<ImageData, "data" | "width" | "height">): boolean {
  const tileSize = 8;
  const sampleStep = 2;
  let darkTileCount = 0;

  for (let tileY = 0; tileY < image.height; tileY += tileSize) {
    for (let tileX = 0; tileX < image.width; tileX += tileSize) {
      let darkSamples = 0;
      let totalSamples = 0;
      for (let y = tileY; y < Math.min(tileY + tileSize, image.height); y += sampleStep) {
        for (let x = tileX; x < Math.min(tileX + tileSize, image.width); x += sampleStep) {
          const offset = (y * image.width + x) * 4;
          const red = image.data[offset] ?? 0;
          const green = image.data[offset + 1] ?? 0;
          const blue = image.data[offset + 2] ?? 0;
          const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
          if (luminance < 90) darkSamples += 1;
          totalSamples += 1;
        }
      }
      if (totalSamples > 0 && darkSamples / totalSamples >= 0.65) {
        darkTileCount += 1;
        if (darkTileCount >= 4) return true;
      }
    }
  }
  return false;
}

export function hasDarkOcrRegions(canvas: HTMLCanvasElement): boolean {
  const context = canvas.getContext("2d");
  if (!context) return false;
  return hasDarkOcrBackground(context.getImageData(0, 0, canvas.width, canvas.height));
}

export function createInvertedOcrCopy(source: HTMLCanvasElement): HTMLCanvasElement | null {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.filter = "invert(1) contrast(1.2)";
  context.drawImage(source, 0, 0);
  return canvas;
}

export function snapshotSelection(video: HTMLVideoElement, rect: CropRect): HTMLCanvasElement | null {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
  const source = sourceCrop(rect, video.videoWidth, video.videoHeight);
  if (source.width < 2 || source.height < 2) return null;
  const size = ocrCanvasSize(source.width, source.height);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.filter = "blur(0.4px) contrast(1.4)";
  ctx.drawImage(video, source.x, source.y, source.width, source.height, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function snapshotCanvas(source: HTMLCanvasElement | null): Promise<HTMLCanvasElement | null> {
  if (!source || source.width < 2 || source.height < 2) return null;
  const size = ocrCanvasSize(source.width, source.height);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.filter = "contrast(1.12)";
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function normalizeOcrText(text: string): string {
  return text
    .replace(/([\p{L}\p{N}])-\s*\n\s*([\p{L}\p{N}])/gu, "$1$2")
    .replace(/[\u200B-\u200F\uFEFF]/g, "")
    .replace(/[^\p{L}\p{M}\p{N}\p{P}\p{Z}\n]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function guessSourceLanguage(text: string): string {
  const lowered = text.toLowerCase();
  if (/[ñ¿¡]/.test(lowered)) return "es";
  if (/[ãõ]/.test(lowered)) return "pt";
  if (/ß/.test(lowered)) return "de";
  const tokens = lowered.match(/[a-záéíóúüñàèìòùâêîôûäöãõç']+/g) ?? [];
  if (tokens.length < 2) return "und";
  const scores = WORD_LISTS.map(({ language, words }) => {
    const known = new Set(words);
    return { language, score: tokens.reduce((total, token) => total + (known.has(token) ? 1 : 0), 0) };
  }).sort((a, b) => b.score - a.score);
  const best = scores[0];
  const second = scores[1];
  if (!best || best.score < 2 || (second && best.score === second.score)) return "und";
  return best.language;
}

export function localLanguageDetector(): LocalDetector {
  return {
    detect: (text) => {
      const detectedLanguage = guessSourceLanguage(text);
      return Promise.resolve([{ detectedLanguage, confidence: detectedLanguage === "und" ? 0 : 0.85 }]);
    },
    destroy: () => undefined,
  };
}

export async function detectSourceLanguage(detector: LocalDetector, text: string): Promise<string> {
  const result = (await detector.detect(text))[0];
  const code = result?.detectedLanguage ?? result?.language ?? "und";
  if (!result || code === "und" || result.confidence < 0.4) {
    throw new Error("No se pudo identificar el idioma. Selecciona un poco más de texto.");
  }
  return code.split("-")[0] ?? code;
}

export function languageName(language: string): string {
  try {
    const name = new Intl.DisplayNames(["es"], { type: "language" }).of(language) ?? language;
    return name.charAt(0).toLocaleUpperCase("es") + name.slice(1);
  } catch {
    return language;
  }
}

export function canvasSignature(canvas: HTMLCanvasElement): string {
  const ctx = canvas.getContext("2d");
  if (!ctx || canvas.width < 1 || canvas.height < 1) return "";
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  const step = Math.max(4, Math.floor((width * height) / 30000) * 4);
  let hash = 2166136261;

  for (let i = 0; i < data.length; i += step) {
    hash ^= data[i] ?? 0;
    hash = Math.imul(hash, 16777619);
    hash ^= data[i + 1] ?? 0;
    hash = Math.imul(hash, 16777619);
    hash ^= data[i + 2] ?? 0;
    hash = Math.imul(hash, 16777619);
  }

  return `${width}x${height}:${hash >>> 0}`;
}