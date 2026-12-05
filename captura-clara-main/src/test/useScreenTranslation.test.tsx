import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useScreenTranslation } from "@/components/recorder/useScreenTranslation";
import { INITIAL_CROP } from "@/components/recorder/crop";
import type { DesktopOcrLine, DesktopTranslationMode } from "@/types/desktop";

const mocks = vi.hoisted(() => ({
  ocrImage: vi.fn(),
  translateLines: vi.fn(),
  guessSourceLanguage: vi.fn(() => "en"),
  hasDarkOcrRegions: vi.fn(() => false),
  createInvertedOcrCopy: vi.fn(() => null as HTMLCanvasElement | null),
}));

vi.mock("@/components/recorder/translation", () => ({
  OCR_INTERVAL_MS: 60_000,
  createInvertedOcrCopy: mocks.createInvertedOcrCopy,
  guessSourceLanguage: mocks.guessSourceLanguage,
  hasDarkOcrRegions: mocks.hasDarkOcrRegions,
  languageName: (language: string) => (language === "en" ? "Inglés" : "Español"),
  normalizeOcrText: (text: string) => text.trim(),
  snapshotSelection: () => {
    const canvas = document.createElement("canvas");
    canvas.width = 100;
    canvas.height = 100;
    canvas.toDataURL = () => "data:image/png;base64,dGVzdA==";
    return canvas;
  },
}));

describe("useScreenTranslation", () => {
  beforeEach(() => {
    mocks.guessSourceLanguage.mockReset().mockReturnValue("en");
    mocks.hasDarkOcrRegions.mockReset().mockReturnValue(false);
    mocks.createInvertedOcrCopy.mockReset().mockReturnValue(null);
    mocks.ocrImage
      .mockReset()
      .mockResolvedValue({
        imageWidth: 100,
        imageHeight: 100,
        lines: [{
          text: "Hello from the selected area",
          rect: { x: 10, y: 20, width: 80, height: 14 },
        }],
      });
    mocks.translateLines.mockReset().mockResolvedValue([{
      translatedText: "Hola desde el área seleccionada",
      sourceLanguage: "en",
      targetLanguage: "es",
    }]);
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: {
        ocrImage: mocks.ocrImage,
        translateLines: mocks.translateLines,
      },
    });
  });

  async function renderWithOcrLines(lines: DesktopOcrLine[]) {
    mocks.ocrImage.mockResolvedValue({
      imageWidth: 400,
      imageHeight: 120,
      lines,
    });
    mocks.translateLines.mockImplementation(async (textLines: string[]) => textLines.map((text) => ({
      translatedText: `Traducido ${text}`,
      sourceLanguage: "en",
      targetLanguage: "es",
    })));
    const videoRef = { current: document.createElement("video") };
    const cropRef = { current: INITIAL_CROP };
    const hook = renderHook(() => useScreenTranslation(videoRef, cropRef, true));
    act(() => hook.result.current.toggle(true));
    await waitFor(() => {
      expect(mocks.translateLines).toHaveBeenCalled();
      expect(hook.result.current.translatedLines.length).toBeGreaterThan(0);
    });
    return hook;
  }

  it("uses Windows OCR and translates newly recognized text through the desktop bridge", async () => {
    const videoRef = { current: document.createElement("video") };
    const cropRef = { current: INITIAL_CROP };
    const { result, unmount, rerender } = renderHook(
      ({ mode }) => useScreenTranslation(videoRef, cropRef, true, undefined, mode),
      { initialProps: { mode: "auto" as DesktopTranslationMode } },
    );

    act(() => result.current.toggle(true));

    await waitFor(() => {
      expect(result.current.text).toBe("Hola desde el área seleccionada");
      expect(result.current.detectedText).toBe("Hello from the selected area");
    });
    expect(result.current.language).toBe("Inglés");
    expect(result.current.isTranslated).toBe(true);
    expect(mocks.ocrImage).toHaveBeenCalledOnce();
    expect(mocks.ocrImage).toHaveBeenCalledWith("data:image/png;base64,dGVzdA==");
    expect(mocks.translateLines).toHaveBeenCalledWith(["Hello from the selected area"], "en", "auto");
    expect(result.current.translatedLines).toEqual([{
      text: "Hello from the selected area",
      rect: { x: 10, y: 20, width: 80, height: 14 },
      translatedText: "Hola desde el área seleccionada",
    }]);

    mocks.guessSourceLanguage.mockReturnValue("es");
    mocks.translateLines.mockResolvedValue([{
      translatedText: "Hello from the selected area",
      sourceLanguage: "es",
      targetLanguage: "en",
    }]);
    rerender({ mode: "offline" });
    await waitFor(() => {
      expect(result.current.text).toBe("Hello from the selected area");
    });
    expect(mocks.translateLines).toHaveBeenLastCalledWith(["Hello from the selected area"], "es", "offline");
    expect(result.current.translatedLines).toEqual([{
      text: "Hello from the selected area",
      rect: { x: 10, y: 20, width: 80, height: 14 },
      translatedText: "Hello from the selected area",
    }]);

    unmount();
  });

  it("runs inverted OCR for dark regions and adds only non-overlapping lines", async () => {
    mocks.hasDarkOcrRegions.mockReturnValue(true);
    const invertedCanvas = document.createElement("canvas");
    invertedCanvas.toDataURL = () => "data:image/png;base64,aW52ZXJ0ZWQ=";
    mocks.createInvertedOcrCopy.mockReturnValue(invertedCanvas);
    mocks.translateLines.mockImplementation(async (textLines: string[]) => textLines.map((text) => ({
      translatedText: `Traducido ${text}`,
      sourceLanguage: "en",
      targetLanguage: "es",
    })));
    mocks.ocrImage.mockImplementation(async (image: string) => ({
      imageWidth: 400,
      imageHeight: 120,
      lines: image.endsWith("aW52ZXJ0ZWQ=")
        ? [
            { text: "Overlapping duplicate", rect: { x: 12, y: 22, width: 80, height: 14 } },
            { text: "Dark button text", rect: { x: 20, y: 60, width: 100, height: 16 } },
          ]
        : [{ text: "Normal text line", rect: { x: 10, y: 20, width: 80, height: 14 } }],
    }));

    const videoRef = { current: document.createElement("video") };
    const cropRef = { current: INITIAL_CROP };
    const hook = renderHook(() => useScreenTranslation(videoRef, cropRef, true));
    act(() => hook.result.current.toggle(true));
    await waitFor(() => {
      expect(hook.result.current.translatedLines).toHaveLength(2);
    });

    expect(mocks.ocrImage).toHaveBeenNthCalledWith(1, "data:image/png;base64,dGVzdA==");
    expect(mocks.ocrImage).toHaveBeenNthCalledWith(2, "data:image/png;base64,aW52ZXJ0ZWQ=");
    expect(mocks.translateLines).toHaveBeenCalledWith(
      ["Normal text line", "Dark button text"],
      "en",
      "auto",
    );
    expect(hook.result.current.translatedLines.map((line) => line.rect)).toEqual([
      { x: 10, y: 20, width: 80, height: 14 },
      { x: 20, y: 60, width: 100, height: 16 },
    ]);
    hook.unmount();
  });

  it("keeps same-row OCR lines separate when the horizontal gap exceeds 1.1 line heights", async () => {
    const hook = await renderWithOcrLines([
      { text: "Account", rect: { x: 10, y: 20, width: 70, height: 20 } },
      { text: "Settings", rect: { x: 110, y: 20, width: 75, height: 20 } },
    ]);

    expect(mocks.translateLines).toHaveBeenCalledWith(["Account", "Settings"], "en", "auto");
    expect(hook.result.current.translatedLines.map((line) => line.rect.x)).toEqual([10, 110]);
    hook.unmount();
  });

  it("keeps short consecutive menu rows separate instead of merging them into a paragraph", async () => {
    const hook = await renderWithOcrLines([
      { text: "Preferences", rect: { x: 20, y: 10, width: 100, height: 16 } },
      { text: "Language", rect: { x: 20, y: 31, width: 100, height: 16 } },
    ]);

    expect(mocks.translateLines).toHaveBeenCalledWith(["Preferences", "Language"], "en", "auto");
    expect(hook.result.current.translatedLines.map((line) => line.rect.y)).toEqual([10, 31]);
    hook.unmount();
  });

  it("keeps wide rows in different columns separate", async () => {
    const hook = await renderWithOcrLines([
      { text: "Left column content", rect: { x: 20, y: 10, width: 220, height: 20 } },
      { text: "Right column content", rect: { x: 55, y: 35, width: 220, height: 20 } },
    ]);

    expect(mocks.translateLines).toHaveBeenCalledWith(
      ["Left column content", "Right column content"],
      "en",
      "auto",
    );
    expect(hook.result.current.translatedLines.map((line) => line.rect.x)).toEqual([20, 55]);
    hook.unmount();
  });

  it("keeps wide aligned rows as separate lines with their original rectangles", async () => {
    const hook = await renderWithOcrLines([
      { text: "This is a wide first paragraph line", rect: { x: 20, y: 10, width: 220, height: 20 } },
      { text: "This is a wide second paragraph line", rect: { x: 20, y: 35, width: 220, height: 20 } },
    ]);

    expect(mocks.translateLines).toHaveBeenCalledWith(
      ["This is a wide first paragraph line", "This is a wide second paragraph line"],
      "en",
      "auto",
    );
    expect(hook.result.current.translatedLines.map((line) => line.rect)).toEqual([
      { x: 20, y: 10, width: 220, height: 20 },
      { x: 20, y: 35, width: 220, height: 20 },
    ]);
    hook.unmount();
  });
});
