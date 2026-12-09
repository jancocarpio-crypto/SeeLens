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
      setMangaLanguage: (language: string | null) => void;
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
