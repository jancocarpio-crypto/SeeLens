import { describe, expect, it } from "vitest";
import {
  OCR_INTERVAL_MS,
  detectSourceLanguage,
  hasDarkOcrBackground,
  guessSourceLanguage,
  languageName,
  localLanguageDetector,
  normalizeOcrText,
  ocrCanvasSize,
} from "@/components/recorder/translation";

describe("Live translation helpers", () => {
  it("reads the selection every 1.5 seconds", () => {
    expect(OCR_INTERVAL_MS).toBe(1500);
  });

  it("enlarges small crops for OCR and shrinks huge ones", () => {
    expect(ocrCanvasSize(100, 50)).toEqual({ width: 450, height: 225 });
    expect(ocrCanvasSize(2000, 1000)).toEqual({ width: 1600, height: 800 });
    expect(ocrCanvasSize(800, 600)).toEqual({ width: 1200, height: 900 });
  });

  it("detects multiple dark background tiles but ignores isolated dark text", () => {
    const width = 16;
    const height = 16;
    const whitePixels = new Uint8ClampedArray(width * height * 4);
    for (let index = 0; index < whitePixels.length; index += 4) {
      whitePixels[index] = 255;
      whitePixels[index + 1] = 255;
      whitePixels[index + 2] = 255;
      whitePixels[index + 3] = 255;
    }
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        const offset = (y * width + x) * 4;
        whitePixels[offset] = 0;
        whitePixels[offset + 1] = 0;
        whitePixels[offset + 2] = 0;
      }
    }
    expect(hasDarkOcrBackground({ data: whitePixels, width, height })).toBe(false);

    const darkButtonPixels = new Uint8ClampedArray(16 * 16 * 4);
    for (let index = 0; index < darkButtonPixels.length; index += 4) {
      darkButtonPixels[index] = 20;
      darkButtonPixels[index + 1] = 30;
      darkButtonPixels[index + 2] = 50;
      darkButtonPixels[index + 3] = 255;
    }
    expect(hasDarkOcrBackground({ data: darkButtonPixels, width, height })).toBe(true);
  });

  it("keeps line breaks while collapsing OCR noise", () => {
    expect(normalizeOcrText("  Hello   world \n\n\n next  ")).toBe("Hello world\n\nnext");
  });

  it("detects Spanish, English and unknown text locally", async () => {
    expect(guessSourceLanguage("El gato está en la mesa y esto es una prueba")).toBe("es");
    expect(guessSourceLanguage("The cat is on the table and this is a test")).toBe("en");
    expect(guessSourceLanguage("Le chat est dans la maison pour une grande fête")).toBe("fr");
    expect(guessSourceLanguage("Der Hund und die Katze sind nicht in dem Haus")).toBe("de");
    expect(guessSourceLanguage("???")).toBe("und");
    const detected = await localLanguageDetector().detect("The cat is on the table and this is a test");
    expect(detected[0]?.detectedLanguage).toBe("en");
  });

  it("uses the browser detector and ignores uncertain results", async () => {
    await expect(detectSourceLanguage({
      detect: async () => [{ detectedLanguage: "en-US", confidence: 0.9 }],
      destroy: () => undefined,
    }, "Hello")).resolves.toBe("en");
    await expect(detectSourceLanguage({
      detect: async () => [{ detectedLanguage: "und", confidence: 0.99 }],
      destroy: () => undefined,
    }, "???")).rejects.toThrow(/idioma/);
  });

  it("names languages in Spanish", () => {
    expect(languageName("en")).toBe("Inglés");
    expect(languageName("es")).toBe("Español");
  });
});
