// ARCHIVO: src/types/desktop.d.ts  (versión con Gemini)
export type DesktopOcrLine = {
  text: string;
  rect: { x: number; y: number; width: number; height: number };
};

export type DesktopOcrResult = {
  imageWidth: number;
  imageHeight: number;
  lines: DesktopOcrLine[];
};

export type DesktopLineTranslation = {
  translatedText: string;
  sourceLanguage: string;
  targetLanguage: string;
};

export type DesktopOfflinePack = {
  id: string;
  name: string;
  modelId: string;
  size: string;
  downloaded: boolean;
};

export type DesktopOfflineDownloadProgress = {
  packId: string;
  progress: number;
};

export type DesktopTranslationMode = "auto" | "online" | "offline";

export type DesktopTranslatedLine = DesktopOcrLine & {
  translatedText: string;
};

// Resultado del motor Gemini del Modo Manga (OCR + globos + traducción en un paso).
export type DesktopMangaGeminiResult =
  | {
    handled: true;
    engine: "gemini";
    tier: "fast" | "quality";
    model: string;
    imageWidth: number;
    imageHeight: number;
    sourceLanguage: string;
    lines: Array<DesktopTranslatedLine & { block?: boolean }>;
  }
  | { handled: false; reason: string };

export type DesktopGeminiStatus = {
  configured: boolean;
  model: string;
  coolingDown: boolean;
  lastError: string;
};

declare global {
  interface Window {
    desktopBridge?: {
      isDesktop: true;
      startLiveCapture: () => Promise<boolean>;
      canCaptureBehindWindow: () => Promise<boolean>;
      onLiveFrame: (callback: (frame: Uint8Array) => void) => () => void;
      onWindowInteraction: (callback: (moving: boolean) => void) => () => void;
      ocrImage: (dataUrl: string) => Promise<DesktopOcrResult>;
      translateLines: (lines: string[], sourceLanguage?: string, mode?: DesktopTranslationMode) => Promise<DesktopLineTranslation[]>;
      setTranslationMode: (mode: DesktopTranslationMode) => void;
      setWindowShape: (rects: Array<{ x: number; y: number; width: number; height: number }> | null) => void;
      listOfflinePacks: () => Promise<DesktopOfflinePack[]>;
      downloadOfflinePack: (packId: string) => Promise<boolean>;
      deleteOfflinePack: (packId: string) => Promise<boolean>;
      onOfflineDownloadProgress: (callback: (progress: DesktopOfflineDownloadProgress) => void) => () => void;
      minimize: () => void;
      azureStatus: () => Promise<{ configured: boolean; region: string }>;
      azureSave: (key: string, region: string) => Promise<{ ok: boolean; message: string }>;
      azureClear: () => Promise<void>;
      azureSignup: () => void;
      azureOpenKeyWindow?: () => void;
      onAzureStatusChanged?: (callback: (status: { configured: boolean; region: string }) => void) => () => void;
      setMangaLanguage: (language: string | null) => void;
      setTranslationLanguages: (source: string, target: string) => void;
      getOcrLanguages: () => Promise<string[]>;
      installOcrLanguage: (code: string) => Promise<{ ok: boolean; message: string }>;
      openLanguageSettings: () => void;
      mangaGeminiTranslate?: (dataUrl: string, options?: { quality?: boolean; manual?: boolean }) => Promise<DesktopMangaGeminiResult>;
      geminiStatus?: () => Promise<DesktopGeminiStatus>;
      geminiSave?: (key: string) => Promise<{ ok: boolean; message: string }>;
      geminiSaveFromClipboard?: () => Promise<{ ok: boolean; message: string }>;
      geminiClear?: () => Promise<void>;
      geminiSignup?: () => void;
      geminiOpenKeyWindow?: () => void;
      onGeminiStatusChanged?: (callback: (status: DesktopGeminiStatus) => void) => () => void;
      close: () => void;
      setTranslationEnabled: (enabled: boolean) => void;
      setTranslationPanelBounds: (bounds: { x: number; y: number; width: number; height: number } | null) => void;
      startRecordingSave: (fileName: string, extension: "mp4" | "webm") => Promise<string | null>;
      writeRecordingChunk: (id: string, chunk: Uint8Array) => Promise<void>;
      finishRecordingSave: (id: string) => Promise<boolean>;
      abortRecordingSave: (id: string) => Promise<void>;
    };
  }
}

export { };
