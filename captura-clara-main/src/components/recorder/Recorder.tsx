import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { Circle, Camera, ArrowRight, Crop, Download, Heart, Languages, BookOpen, Sparkles, Zap, Mic, Minus, Monitor, Moon, Move, Pause, Play, RotateCcw, Settings2, ShieldCheck, Square, Sun, Video, Volume2, X } from "lucide-react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { DesktopOfflinePack, DesktopTranslationMode } from "@/types/desktop";
import { CameraBubble } from "./CameraBubble";
import { AreaSelector } from "./AreaSelector";
import { LegalFooter } from "./LegalFooter";
import { formatTime, safeFileName } from "./format";

type Phase = "setup" | "selecting" | "countdown" | "recording" | "done";
type Quality = "720" | "1080";
type ElectronRegionStyle = CSSProperties & { WebkitAppRegion: "drag" | "no-drag" };

const dragRegionStyle: ElectronRegionStyle = { WebkitAppRegion: "drag" };
const noDragRegionStyle: ElectronRegionStyle = { WebkitAppRegion: "no-drag" };

function pickMime(): string {
  const options = ["video/mp4;codecs=avc1,mp4a", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
  return options.find((t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t)) ?? "video/webm";
}

async function saveDesktopRecording(blob: Blob, fileName: string): Promise<void> {
  const bridge = window.desktopBridge;
  if (!bridge) return;
  if (blob.size === 0) {
    toast.error("La grabaciónestá vací­a y no se puede guardar.");
    return;
  }

  const extension = blob.type.includes("mp4") ? "mp4" : "webm";
  let saveId: string | null = null;
  try {
    saveId = await bridge.startRecordingSave(safeFileName(fileName), extension);
    if (!saveId) return;
    const chunkSize = 4 * 1024 * 1024;
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      const bytes = new Uint8Array(await blob.slice(offset, offset + chunkSize).arrayBuffer());
      await bridge.writeRecordingChunk(saveId, bytes);
    }
    const completedSaveId = saveId;
    saveId = null;
    await bridge.finishRecordingSave(completedSaveId);
    toast.success("La grabación se guardó correctamente.");
  } catch (error) {
    if (saveId) {
      try {
        await bridge.abortRecordingSave(saveId);
      } catch (abortError) {
        console.error("No se pudo limpiar el archivo de grabaciónincompleto:", abortError);
      }
    }
    console.error("No se pudo guardar la grabación:", error);
    toast.error(error instanceof Error ? `No se pudo guardar la grabación: ${error.message}` : "No se pudo guardar la grabación.");
  }
}

// Los idiomas los genera el navegador: no hay lista escrita a mano.
const languageNames = typeof Intl !== "undefined" && "DisplayNames" in Intl
  ? new Intl.DisplayNames(["es"], { type: "language", fallback: "none" })
  : null;
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const plainText = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const languageLabel = (code: string) => {
  try {
    const name = languageNames?.of(code);
    return name ? capitalize(name) : code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
};
let allLanguagesCache: Array<{ code: string; name: string }> | null = null;
function allLanguages() {
  if (allLanguagesCache) return allLanguagesCache;
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const list: Array<{ code: string; name: string }> = [];
  for (const first of letters) {
    for (const second of letters) {
      const code = first + second;
      try {
        const name = languageNames?.of(code);
        if (name) list.push({ code, name: capitalize(name) });
      } catch {
        // código no válido: se ignora
      }
    }
  }
  allLanguagesCache = list.sort((a, b) => a.name.localeCompare(b.name, "es"));
  return allLanguagesCache;
}

export function Recorder() {
  const [desktopMode] = useState(() => typeof window !== "undefined" && !!window.desktopBridge);
  const [dark, setDark] = useState(true);
  const [phase, setPhase] = useState<Phase>("setup");
  const [systemAudio, setSystemAudio] = useState(true);
  const [audioSettingsOpen, setAudioSettingsOpen] = useState(false);
  const [mic, setMic] = useState(false);
  const [camera, setCamera] = useState(false);
  const [quality, setQuality] = useState<Quality>("1080");
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [micId, setMicId] = useState("");
  const [count, setCount] = useState(3);
  const [elapsed, setElapsed] = useState(0);
  const [paused, setPaused] = useState(false);
  const [camStream, setCamStream] = useState<MediaStream | null>(null);
  const [videoUrl, setVideoUrl] = useState("");
  const [blob, setBlob] = useState<Blob | null>(null);
  const [fileName, setFileName] = useState("");
  const [supported, setSupported] = useState(true);
  const [area, setArea] = useState(desktopMode);
  const [desktopTranslationEnabled, setDesktopTranslationEnabled] = useState(false);
  const [recordWithTranslation, setRecordWithTranslation] = useState(desktopMode);
  const [mangaMode, setMangaMode] = useState(false);
  type GeminiPageState = { model: string; tier: string; pending: boolean; retranslating: boolean; error: string };
  const [geminiPage, setGeminiPage] = useState<GeminiPageState>({ model: "", tier: "", pending: false, retranslating: false, error: "" });
  useEffect(() => {
    const update = (event: Event) => setGeminiPage((event as CustomEvent<GeminiPageState>).detail);
    window.addEventListener("seelens:gemini-state", update);
    return () => window.removeEventListener("seelens:gemini-state", update);
  }, []);
  const [mangaLanguage, setMangaLanguage] = useState("ja");
    const [sourceLanguage, setSourceLanguage] = useState(() => {
    const saved = typeof window !== "undefined" ? localStorage.getItem("seelens_source_language") : null;
    return saved && /^[a-z]{2,3}$/.test(saved) ? saved : "es";
    
  });
  const [targetLanguage, setTargetLanguage] = useState(() => {
    const saved = typeof window !== "undefined" ? localStorage.getItem("seelens_target_language") : null;
    return saved && /^[a-z]{2,3}$/.test(saved) ? saved : "es";
  });
  const [ocrLanguages, setOcrLanguages] = useState<string[]>([]);
  const [languageMenu, setLanguageMenu] = useState<"source" | "target" | "add" | null>(null);
  const [installingLanguage, setInstallingLanguage] = useState<string | null>(null);
  const [languageQuery, setLanguageQuery] = useState("");
  const [addingLanguage, setAddingLanguage] = useState(false);
  const [myTargets, setMyTargets] = useState<string[]>(() => {
    if (typeof window === "undefined") return ["es", "en"];
    try {
      const saved = JSON.parse(localStorage.getItem("seelens_target_list") ?? "null");
      if (Array.isArray(saved)) {
        const valid = saved.filter((code) => typeof code === "string" && /^[a-z]{2,3}$/.test(code));
        if (valid.length > 0) return valid;
      }
    } catch {
      // se usa la lista por defecto
    }
    return ["es", "en"];
  });
      
  const [azureConfigured, setAzureConfigured] = useState(false);
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [translationMode, setTranslationMode] = useState<DesktopTranslationMode>(() => {
    const savedMode = typeof window !== "undefined" ? localStorage.getItem("seelens_translation_mode") : null;
    return savedMode === "online" || savedMode === "offline" ? savedMode : "auto";
  });
  const [offlineManagerOpen, setOfflineManagerOpen] = useState(() => (
    typeof window !== "undefined"
    && !!window.desktopBridge
    && localStorage.getItem("seelens_offline_wizard_done") !== "true"
  ));
  const [offlineSetupRequired, setOfflineSetupRequired] = useState(() => (
    typeof window !== "undefined"
    && !!window.desktopBridge
    && localStorage.getItem("seelens_offline_wizard_done") !== "true"
  ));
  const [offlinePacks, setOfflinePacks] = useState<DesktopOfflinePack[]>([]);
  const [selectedOfflinePacks, setSelectedOfflinePacks] = useState<string[]>(["en-es"]);
  const [offlineDownloadProgress, setOfflineDownloadProgress] = useState<number | null>(null);
  const [offlineDownloading, setOfflineDownloading] = useState(false);
  const [displayStream, setDisplayStream] = useState<MediaStream | null>(null);
  const [areaReady, setAreaReady] = useState(false);
  const [areaExpanded, setAreaExpanded] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const captureRef = useRef<(() => MediaStream) | null>(null);
  const busyRef = useRef(false);
  const displayTrackRef = useRef<MediaStreamTrack | null>(null);
  const displayEndedRef = useRef<(() => void) | null>(null);
  const offlineDownloadBatchRef = useRef({ ids: [] as string[], index: 0 });
  const shapeToolbarRef = useRef<HTMLElement | null>(null);
  const offlineManagerCardRef = useRef<HTMLElement | null>(null);
  const setTranslationEnabled = (enabled: boolean) => {
    setDesktopTranslationEnabled(enabled);
    window.desktopBridge?.setTranslationEnabled(enabled);
  };
  const refreshOfflinePacks = useCallback(async () => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    setOfflinePacks(await bridge.listOfflinePacks());
  }, []);

  const areaCaptureReady = useCallback((capture: (() => MediaStream) | null) => {
    captureRef.current = capture;
    setAreaReady(!!capture);
  }, []);

  const recRef = useRef<MediaRecorder | null>(null);
  const streamsRef = useRef<MediaStream[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timeRef = useRef({ start: 0, acc: 0 });

  useEffect(() => {
    const saved = localStorage.getItem("mirror-theme");
    if (saved === "light") setDark(false);
    setSupported(!!navigator.mediaDevices?.getDisplayMedia && typeof MediaRecorder !== "undefined");
  }, []);
  useEffect(() => {
    if (!desktopMode) return;
    localStorage.setItem("seelens_translation_mode", translationMode);
    window.desktopBridge?.setTranslationMode(translationMode);
  }, [desktopMode, translationMode]);
  // Idiomas: se guardan, se avisan al proceso principal y se vuelve a escanear.
  useEffect(() => {
    if (!desktopMode) return;
    localStorage.setItem("seelens_source_language", sourceLanguage);
    localStorage.setItem("seelens_target_language", targetLanguage);
    window.desktopBridge?.setTranslationLanguages(sourceLanguage, targetLanguage);
    window.dispatchEvent(new Event("seelens:manga-changed"));
  }, [desktopMode, sourceLanguage, targetLanguage]);

  // Idiomas con OCR instalado en este equipo.
  useEffect(() => {
    if (!desktopMode) return;
    void window.desktopBridge?.getOcrLanguages()
      .then(setOcrLanguages)
      .catch(() => setOcrLanguages(["en", "es"]));
  }, [desktopMode]);

  // El origen siempre debe ser un idioma con OCR instalado (se prefiere inglés).
  useEffect(() => {
    if (ocrLanguages.length > 0 && !ocrLanguages.includes(sourceLanguage)) {
      const preferred = ["en", ...ocrLanguages].find((code) => ocrLanguages.includes(code) && code !== targetLanguage);
      setSourceLanguage(preferred ?? ocrLanguages[0] ?? "en");
    }
  }, [ocrLanguages, sourceLanguage, targetLanguage]);

  // Origen y destino no pueden ser el mismo idioma.
   useEffect(() => {
    if (sourceLanguage === targetLanguage) {
      const fallback = myTargets.find((code) => code !== sourceLanguage) ?? (sourceLanguage === "es" ? "en" : "es");
      setTargetLanguage(fallback);
    }
  }, [sourceLanguage, targetLanguage, myTargets]);
 

  // Cierra la lista al hacer clic fuera.
  useEffect(() => {
    if (!languageMenu) return;
    const close = (event: globalThis.PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-language-menu], [data-language-chip]")) return;
      setLanguageMenu(null);
    };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [languageMenu]);

  // La lista personal de destinos se guarda, y siempre incluye el destino actual.
  useEffect(() => {
    if (!myTargets.includes(targetLanguage)) {
      setMyTargets((previous) => [...previous, targetLanguage]);
      return;
    }
    localStorage.setItem("seelens_target_list", JSON.stringify(myTargets));
  }, [myTargets, targetLanguage]);

  const installLanguage = async (code: string) => {
    const bridge = window.desktopBridge;
    if (!bridge || installingLanguage) return;
    setInstallingLanguage(code);
    try {
      const result = await bridge.installOcrLanguage(code);
      const list = await bridge.getOcrLanguages();
      setOcrLanguages(list);
      if (result.ok && list.includes(code)) {
        setSourceLanguage(code);
        setAddingLanguage(false);
        setLanguageMenu(null);
        toast.success(`${languageLabel(code)} instalado y elegido como idioma de origen.`);
      } else if (result.ok) {
        toast.warning("Se instaló, pero Windows aún no lo muestra. Reinicia SeeLens e inténtalo de nuevo.");
      } else {
        toast.error(result.message);
      }
    } catch {
      toast.error("No se pudo instalar el idioma.");
    } finally {
      setInstallingLanguage(null);
    }
  };
  
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!desktopMode || !bridge) return;
    void refreshOfflinePacks().catch((error: unknown) => {
      console.error("No se pudieron cargar los paquetes Offline:", error);
      toast.error("No se pudieron cargar los paquetes Offline.");
    });
    return bridge.onOfflineDownloadProgress(({ packId, progress }) => {
      const batch = offlineDownloadBatchRef.current;
      if (!batch.ids.length || batch.ids[batch.index] !== packId) return;
      setOfflineDownloadProgress(Math.round((batch.index * 100 + progress) / batch.ids.length));
    });
  }, [desktopMode, refreshOfflinePacks]);
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!desktopMode || !bridge) return;
    if (!offlineManagerOpen) {
      bridge.setWindowShape(null);
      return;
    }
    let frame = 0;
    const updateShape = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const toolbar = shapeToolbarRef.current?.getBoundingClientRect();
        const manager = offlineManagerCardRef.current?.getBoundingClientRect();
        if (!toolbar || !manager) return;
        const viewportWidth = document.documentElement.clientWidth;
        const viewportHeight = document.documentElement.clientHeight;
        const border = 6;
        const rects = [
          toolbar,
          manager,
          { x: 0, y: 0, width: viewportWidth, height: border },
          { x: 0, y: viewportHeight - border, width: viewportWidth, height: border },
          { x: 0, y: border, width: border, height: viewportHeight - border * 2 },
          { x: viewportWidth - border, y: border, width: border, height: viewportHeight - border * 2 },
        ].map((rect) => {
          const x = Math.max(0, Math.floor(rect.x));
          const y = Math.max(0, Math.floor(rect.y));
          const right = Math.min(viewportWidth, Math.ceil(rect.x + rect.width));
          const bottom = Math.min(viewportHeight, Math.ceil(rect.y + rect.height));
          return { x, y, width: right - x, height: bottom - y };
        }).filter((rect) => rect.width > 0 && rect.height > 0);
        bridge.setWindowShape(rects);
      });
    };
    const observer = new ResizeObserver(updateShape);
    if (shapeToolbarRef.current) observer.observe(shapeToolbarRef.current);
    if (offlineManagerCardRef.current) observer.observe(offlineManagerCardRef.current);
    window.addEventListener("resize", updateShape);
    updateShape();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", updateShape);
      bridge.setWindowShape(null);
    };
  }, [desktopMode, offlineManagerOpen]);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem("mirror-theme", dark ? "dark" : "light");
  }, [dark]);

  useEffect(() => {
    if (!areaExpanded) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const exit = (event: KeyboardEvent) => { if (event.key === "Escape") setAreaExpanded(false); };
    window.addEventListener("keydown", exit);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", exit);
    };
  }, [areaExpanded]);

  const loadMics = useCallback(async () => {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const list = devices.filter((d) => d.kind === "audioinput");
    setMics(list);
    setMicId((cur) => cur || list[0]?.deviceId || "");
  }, []);

  const toggleMic = async (on: boolean) => {
    setMic(on);
    if (!on) return;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      await loadMics();
    } catch {
      setMic(false);
      toast.error("No se pudo acceder al micrófono. Revisa los permisos del navegador.");
    }
  };

  const toggleAudioSettings = () => {
    const open = !audioSettingsOpen;
    setAudioSettingsOpen(open);
    if (open) {
      void loadMics().catch((error: unknown) => {
        console.error("No se pudieron cargar los micrófonos disponibles:", error);
        toast.error("No se pudieron cargar los micrófonos disponibles.");
      });
    }
  };

  // Cierra el panel de ajustes al pulsar en cualquier otro lugar de la ventana.
  useEffect(() => {
    if (!audioSettingsOpen) return;
    const closeOnOutsidePress = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-audio-settings]")) return;
      setAudioSettingsOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePress, true);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePress, true);
  }, [audioSettingsOpen]);

  // Modo manga: avisa al proceso principal para que lea y traduzca en el idioma elegido.
  useEffect(() => {
    window.desktopBridge?.setMangaLanguage(mangaMode ? mangaLanguage : null);
    window.dispatchEvent(new Event("seelens:manga-changed"));
  }, [mangaMode, mangaLanguage]);

  // Azure: la clave se configura en una ventana aparte; aquí solo se muestra si está activa.
  useEffect(() => {
    const bridge = window.desktopBridge;
    void bridge?.azureStatus().then((status) => setAzureConfigured(status.configured)).catch(() => undefined);
    return bridge?.onAzureStatusChanged?.((status) => setAzureConfigured(status.configured));
  }, []);

  // Gemini: la clave se configura en una ventana aparte; aquí solo se muestra si está activa.
  useEffect(() => {
    const bridge = window.desktopBridge;
    void bridge?.geminiStatus?.().then((status) => setGeminiConfigured(status.configured)).catch(() => undefined);
    return bridge?.onGeminiStatusChanged?.((status) => {
      setGeminiConfigured(status.configured);
      window.dispatchEvent(new Event("seelens:manga-changed")); // reescanea con el motor nuevo
    });
  }, []);

  const finishOfflineSetup = (mode?: DesktopTranslationMode) => {
    localStorage.setItem("seelens_offline_wizard_done", "true");
    setOfflineSetupRequired(false);
    if (mode) setTranslationMode(mode);
    setOfflineManagerOpen(false);
  };

  const downloadSelectedOfflinePacks = async () => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    if (selectedOfflinePacks.length === 0) {
      toast.error("Selecciona al menos un paquete de idioma.");
      return;
    }
    offlineDownloadBatchRef.current = { ids: [...selectedOfflinePacks], index: 0 };
    setOfflineDownloading(true);
    setOfflineDownloadProgress(0);
    try {
      for (let index = 0; index < selectedOfflinePacks.length; index += 1) {
        const packId = selectedOfflinePacks[index];
        if (!packId) continue;
        offlineDownloadBatchRef.current.index = index;
        await bridge.downloadOfflinePack(packId);
        await refreshOfflinePacks();
      }
      setOfflineDownloadProgress(100);
      finishOfflineSetup();
      toast.success("Paquetes Offline descargados correctamente.");
    } catch (error) {
      console.error("No se pudieron descargar los paquetes Offline:", error);
      toast.error(error instanceof Error ? `No se pudo descargar el paquete: ${error.message}` : "No se pudo descargar el paquete Offline.");
    } finally {
      setOfflineDownloading(false);
      offlineDownloadBatchRef.current = { ids: [], index: 0 };
    }
  };

  const deleteOfflinePack = async (packId: string) => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    try {
      await bridge.deleteOfflinePack(packId);
      await refreshOfflinePacks();
      toast.success("Paquete Offline eliminado.");
    } catch (error) {
      console.error("No se pudo eliminar el paquete Offline:", error);
      toast.error(error instanceof Error ? `No se pudo eliminar el paquete: ${error.message}` : "No se pudo eliminar el paquete Offline.");
    }
  };

  const toggleCamera = async (on: boolean) => {
    setCamera(on);
    if (on) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 640 } });
        setCamStream(s);
      } catch {
        setCamera(false);
        toast.error("No se pudo acceder a la cámara.");
      }
    } else {
      camStream?.getTracks().forEach((t) => t.stop());
      setCamStream(null);
    }
  };

  // timer
  useEffect(() => {
    if (phase !== "recording" || paused) return;
    const id = setInterval(() => setElapsed(timeRef.current.acc + Date.now() - timeRef.current.start), 250);
    return () => clearInterval(id);
  }, [phase, paused]);

  const cleanup = useCallback(() => {
    if (displayTrackRef.current && displayEndedRef.current) {
      displayTrackRef.current.removeEventListener("ended", displayEndedRef.current);
    }
    displayTrackRef.current = null;
    displayEndedRef.current = null;
    streamsRef.current.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    streamsRef.current = [];
    void audioCtxRef.current?.close();
    audioCtxRef.current = null;
    if (!desktopMode) captureRef.current = null;
    setDisplayStream(null);
    setAreaReady(desktopMode ? !!captureRef.current : false);
    setAreaExpanded(false);
    busyRef.current = false;
    setPreparing(false);
  }, [desktopMode]);

  useEffect(() => () => {
    const recorder = recRef.current;
    if (recorder) {
      recorder.onstop = null;
      if (recorder.state !== "inactive") recorder.stop();
    }
    if (displayTrackRef.current && displayEndedRef.current) {
      displayTrackRef.current.removeEventListener("ended", displayEndedRef.current);
    }
    displayTrackRef.current = null;
    displayEndedRef.current = null;
    streamsRef.current.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    void audioCtxRef.current?.close();
  }, []);
  useEffect(() => () => { if (videoUrl) URL.revokeObjectURL(videoUrl); }, [videoUrl]);

  const stop = useCallback(() => {
    const r = recRef.current;
    if (r && r.state !== "inactive") r.stop();
  }, []);
  const installStamp =
    (window.desktopBridge as { getInstallStamp?: () => string } | undefined)?.getInstallStamp?.() || "default";
  const KOFI_HIDE_KEY = `seelens_kofi_hide_until_${installStamp}`;

  const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

  const [promoModal, setPromoModal] = useState<{
    title: string;
    description?: string;
    cta: string;
    url: string;
    hotmartUrl?: string;
    hotmartCta?: string;
  } | null>(null);
  const [donationUrl, setDonationUrl] = useState<string>("https://ko-fi.com/janco302401");
  const [showExitDonation, setShowExitDonation] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const defaultPromo = {
      title: "Publicidad",
      description: "Descubre uno de los programas mas virales y recomendados actualmente",
      cta: "Visitar",
      url: "https://uplcm.com/4/12423602",
      hotmartUrl: "https://go.hotmart.com/R108799379C",
      hotmartCta: "Ver programa recomendado",
    };

    fetch("https://raw.githubusercontent.com/jancocarpio-crypto/SeeLens/main/promo.json", {
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (data?.donationUrl) {
          setDonationUrl(String(data.donationUrl));
        }
        if (data && data.active === false) return;

        setPromoModal({
          title: String(data?.title || defaultPromo.title),
          description: data?.description ? String(data.description) : defaultPromo.description,
          cta: String(data?.cta || defaultPromo.cta),
          url: String(data?.url || defaultPromo.url),
          hotmartUrl: data?.hotmartUrl ? String(data.hotmartUrl) : defaultPromo.hotmartUrl,
          hotmartCta: data?.hotmartCta ? String(data.hotmartCta) : defaultPromo.hotmartCta,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setPromoModal(defaultPromo);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleRequestClose = () => {
    try {
      const hideUntil = Number(localStorage.getItem(KOFI_HIDE_KEY) || "0");
      if (hideUntil > Date.now()) {
        window.desktopBridge?.close();
        return;
      }
    } catch {
      // Si localStorage no está disponible, muestra la opción de donación
    }
    setShowExitDonation(true);
  };

  const handleKofiDonateClick = (e?: React.MouseEvent) => {
    e?.preventDefault();
    e?.stopPropagation();
    try {
      localStorage.setItem(KOFI_HIDE_KEY, String(Date.now() + THIRTY_DAYS_MS));
    } catch {
      // Ignorar si el almacenamiento está restringido
    }
    window.open(donationUrl, "_blank", "noopener,noreferrer");
    setShowExitDonation(false);
  };

  const [frozenSnapshot, setFrozenSnapshot] = useState<{
    dataUrl: string;
  } | null>(null);

  useEffect(() => {
    const onSaved = (event: Event) => {
      if ((event as CustomEvent<{ ok: boolean }>).detail?.ok) {
        setFrozenSnapshot(null); // Reanuda (descongela) automáticamente la ventana
        toast.success("Imagen guardada");
      } else {
        toast.error("No se pudo guardar la imagen JPG");
      }
    };
    window.addEventListener("seelens:jpg-saved", onSaved);
    return () => window.removeEventListener("seelens:jpg-saved", onSaved);
  }, []);

  // Bloquea el cambio de tamaño de la ventana mientras hay una captura congelada
  useEffect(() => {
    const bridge = window.desktopBridge as { setWindowResizable?: (r: boolean) => void } | undefined;
    bridge?.setWindowResizable?.(frozenSnapshot === null);
  }, [frozenSnapshot]);


  // Al mover o redimensionar la ventana en vivo, se apaga "Traducir / Traducir manga"
  // para reenfocar el área. Con una captura congelada NO se apaga: la imagen no cambia.
  const frozenRef = useRef(false);
  frozenRef.current = frozenSnapshot !== null;
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    return bridge.onWindowInteraction((moving) => {
      if (moving && !frozenRef.current) {
        setDesktopTranslationEnabled(false);
        bridge.setTranslationEnabled(false);
      }
    });
  }, []);

  const captureAreaDataUrl = async (): Promise<string> => {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30 } },
      audio: false,
    });
    const video = document.createElement("video");
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    await new Promise((r) => setTimeout(r, 120));

    const vw = video.videoWidth || window.screen.width;
    const vh = video.videoHeight || window.screen.height;
    const scaleX = vw / window.screen.width;
    const scaleY = vh / window.screen.height;

    // Se recorta exactamente la zona que muestra el visor en vivo, para que la imagen congelada no se desplace.
    const liveArea = document.querySelector(".desktop-live-canvas")?.getBoundingClientRect();
    const areaLeft = liveArea?.left ?? 6;
    const areaTop = liveArea?.top ?? 48;
    const areaWidth = liveArea?.width ?? window.innerWidth - 12;
    const areaHeight = liveArea?.height ?? Math.max(80, window.innerHeight - 54);
    const winX = Math.max(0, Math.round((window.screenX + areaLeft) * scaleX));
    const winY = Math.max(0, Math.round((window.screenY + areaTop) * scaleY));
    const cropW = Math.min(vw - winX, Math.round(areaWidth * scaleX));
    const cropH = Math.min(vh - winY, Math.round(areaHeight * scaleY));

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, cropW);
    canvas.height = Math.max(1, cropH);
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, cropW, cropH);
      ctx.drawImage(video, winX, winY, cropW, cropH, 0, 0, cropW, cropH);
    }

    stream.getTracks().forEach((t) => t.stop());
    return canvas.toDataURL("image/jpeg", 0.95);
  };

  const freezeScreenshot = async () => {
    try {
      const dataUrl = await captureAreaDataUrl();
      setFrozenSnapshot({ dataUrl });
    } catch {
      toast.error("No se pudo congelar la pantalla");
    }
  };

  // Guarda exactamente lo que se ve: la imagen congelada con el texto traducido encima.
  const saveFrozenJpg = () => {
    if (!frozenSnapshot) return;
    window.dispatchEvent(new Event("seelens:save-jpg"));
  };


  const start = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setPreparing(true);
    const h = quality === "1080" ? 1080 : 720;
    let display: MediaStream;
    const captureSupportError = "La vista en vivo requiere Windows 10 versión 2004 o posterior.";
    try {
      if (desktopMode && window.desktopBridge && !(await window.desktopBridge.canCaptureBehindWindow())) {
        throw new Error(captureSupportError);
      }
      display = await navigator.mediaDevices.getDisplayMedia({
        video: { height: { ideal: h }, width: { ideal: Math.round((h * 16) / 9) }, frameRate: { ideal: 30 } },
        audio: systemAudio,
      });
    } catch (error) {
      if (error instanceof Error && error.message === captureSupportError) {
        toast.error(error.message);
      } else {
        toast("grabacióncancelada", { description: "No se seleccionóninguna pantalla." });
      }
      busyRef.current = false;
      setPreparing(false);
      return;
    }
    streamsRef.current = [display];
    const displayTrack = display.getVideoTracks()[0];
    const onDisplayEnded = () => {
      if (recRef.current && recRef.current.state !== "inactive") stop();
      else { cleanup(); setPhase("setup"); }
    };
    if (displayTrack) {
      displayTrackRef.current = displayTrack;
      displayEndedRef.current = onDisplayEnded;
      displayTrack.addEventListener("ended", onDisplayEnded, { once: true });
    }
    if (area) {
      setDisplayStream(display);
      setPhase("selecting");
      busyRef.current = false;
      setPreparing(false);
      return;
    }
    await beginRecording(display);
  };

  const beginRecording = useCallback(async (display: MediaStream) => {
    busyRef.current = true;
    setPreparing(true);
    const h = quality === "1080" ? 1080 : 720;
    try {
      let capture = display;
      if (area) {
        const getCapture = captureRef.current;
        if (!getCapture) throw new Error("Selection not ready");
        capture = getCapture();
        streamsRef.current.push(capture);
      }
      let micStream: MediaStream | null = null;
      if (mic) {
        try {
          micStream = await navigator.mediaDevices.getUserMedia({ audio: micId ? { deviceId: { exact: micId } } : true });
          streamsRef.current.push(micStream);
        } catch {
          toast.error("No se pudo usar el micrófono; se grabará sin él.");
        }
      }

      const audioSources = [display, micStream].filter((s): s is MediaStream => !!s && s.getAudioTracks().length > 0);
      if (systemAudio && display.getAudioTracks().length === 0) {
        toast("Sin audio del sistema", { description: "Marca Â«Compartir audioÂ» en el diálogo del navegador para incluirlo." });
      }
      const tracks: MediaStreamTrack[] = [...capture.getVideoTracks()];
      if (audioSources.length === 1) {
        const source = audioSources[0];
        if (source) tracks.push(...source.getAudioTracks());
      } else if (audioSources.length > 1) {
        const ctx = new AudioContext();
        audioCtxRef.current = ctx;
        const dest = ctx.createMediaStreamDestination();
        audioSources.forEach((s) => ctx.createMediaStreamSource(s).connect(dest));
        tracks.push(...dest.stream.getAudioTracks());
      }
      const combined = new MediaStream(tracks);

      const mimeType = pickMime();
      const rec = new MediaRecorder(combined, { mimeType, videoBitsPerSecond: h === 1080 ? 8_000_000 : 5_000_000 });
      chunksRef.current = [];
      rec.ondataavailable = (e) => e.data.size > 0 && chunksRef.current.push(e.data);
      rec.onstop = () => {
        const actualMime = rec.mimeType || chunksRef.current[0]?.type || mimeType;
        const b = new Blob(chunksRef.current, { type: actualMime.split(";")[0] ?? "video/webm" });
        setBlob(b);
        setVideoUrl(URL.createObjectURL(b));
        const d = new Date();
        const recordingName = `grabación${d.toLocaleDateString("es")} ${d.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" })}`;
        setFileName(recordingName);
        cleanup();
        setPhase("done");
        if (desktopMode) void saveDesktopRecording(b, recordingName);
      };
      recRef.current = rec;

      rec.onerror = () => {
        toast.error("No se pudo completar la grabación. Inténtalo de nuevo.");
        rec.onstop = null;
        if (rec.state !== "inactive") rec.stop();
        cleanup();
        setPhase("setup");
      };

      if (display.getVideoTracks()[0]?.readyState !== "live") {
        cleanup();
        setPhase("setup");
        return;
      }

      if (!desktopMode) {
        setPhase("countdown");
        for (let i = 3; i > 0; i--) {
          setCount(i);
          await new Promise((r) => setTimeout(r, 1000));
          if (display.getVideoTracks()[0]?.readyState === "ended") {
            cleanup();
            setPhase("setup");
            return;
          }
        }
      }
      rec.start(1000);
      timeRef.current = { start: Date.now(), acc: 0 };
      setElapsed(0);
      setPaused(false);
      busyRef.current = false;
      setPreparing(false);
      setPhase("recording");
    } catch {
      toast.error("No se pudo iniciar la grabación. Revisa los permisos o prueba en Chrome.");
      cleanup();
      setPhase("setup");
    }
  }, [area, cleanup, desktopMode, mic, micId, quality, systemAudio]);

  useEffect(() => {
    if (!desktopMode || !displayStream || phase !== "selecting") return;
    if (areaReady) {
      if (!busyRef.current) void beginRecording(displayStream);
      return;
    }
    const timeout = window.setTimeout(() => {
      if (busyRef.current) return;
      toast.error("La captura no estuvo lista a tiempo. Inténtalo de nuevo.");
      cleanup();
      setPhase("setup");
    }, 10000);
    return () => window.clearTimeout(timeout);
  }, [areaReady, beginRecording, cleanup, desktopMode, displayStream, phase]);

  const togglePause = () => {
    const r = recRef.current;
    if (!r) return;
    if (r.state === "recording") {
      r.pause();
      timeRef.current.acc += Date.now() - timeRef.current.start;
      setPaused(true);
    } else if (r.state === "paused") {
      r.resume();
      timeRef.current.start = Date.now();
      setPaused(false);
    }
  };

  const ext = blob?.type.includes("mp4") ? "mp4" : "webm";
  const download = async () => {
    if (!blob) return;
    const bridge = window.desktopBridge;
    if (bridge) {
      await saveDesktopRecording(blob, fileName);
      return;
    }
    const a = document.createElement("a");
    a.href = videoUrl;
    a.download = `${safeFileName(fileName)}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const reset = () => {
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    setVideoUrl("");
    setBlob(null);
    setElapsed(0);
    setPhase("setup");
  };

  const sizeMb = blob ? (blob.size / 1024 / 1024).toFixed(1) : "0";

  if (desktopMode) {
    return (
      <div className="desktop-overlay-shell">
        <header ref={shapeToolbarRef} className="desktop-toolbar electron-titlebar" style={dragRegionStyle}>
          <div className="desktop-toolbar-main">
            <div className="desktop-drag-indicator" aria-hidden="true">
              <Move className="size-4" />
              <span>Area de captura</span>
            </div>
            <div className="desktop-toolbar-controls electron-interactive">
              {!frozenSnapshot ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => void freezeScreenshot()}
                  onPointerDown={(e) => e.stopPropagation()}
                  title="Congelar pantalla para traducir y guardar JPG"
                  style={noDragRegionStyle}
                >
                  <Camera className="size-3.5" />
                  Capturar
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    onClick={saveFrozenJpg}
                    onPointerDown={(e) => e.stopPropagation()}
                    title="Guardar imagen en JPG (con la traducción que ves)"
                    style={noDragRegionStyle}
                  >
                    <Download className="size-3.5" />
                    Guardar JPG
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setFrozenSnapshot(null);
                      setTranslationEnabled(false);
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    title="Volver a vista en vivo"
                    style={noDragRegionStyle}
                  >
                    Reanudar
                  </Button>
                </>
              )}
          
              <div
                className={`desktop-translation-toggle${mangaMode ? " rounded-full ring-2 ring-amber-400 text-amber-300" : ""}`}
                title={mangaMode ? `Traducción de manga activa (${mangaLanguage.toUpperCase()})` : undefined}
              >
                {mangaMode ? (
                  <span
                    className="inline-flex h-4 min-w-[1.25rem] items-center justify-center rounded border border-amber-400 px-0.5 text-[9px] font-bold leading-none"
                    aria-hidden="true"
                  >
                    {mangaLanguage.toUpperCase()}
                  </span>
                ) : (
                  <Languages className="size-4" aria-hidden="true" />
                )}
                {mangaMode ? (
                  <span className="flex flex-col text-[10px] font-semibold leading-[1.1]">
                    <span>Traducir</span>
                    <span>manga</span>
                  </span>
                ) : (
                  <span>Traducir</span>
                )}
                <Switch
                  aria-label={mangaMode ? "Auto-traducción de manga en vivo" : "Auto-traducción en vivo"}
                  checked={desktopTranslationEnabled}
                  onCheckedChange={setTranslationEnabled}
                  style={noDragRegionStyle}
                />
              </div>

              {!mangaMode && (
                <div className="inline-flex items-center gap-1" style={noDragRegionStyle}>
                  <button
                    type="button"
                    data-language-chip=""
                    className="inline-flex h-5 min-w-[1.5rem] items-center justify-center rounded border border-white/30 px-1 text-[10px] font-bold leading-none hover:bg-white/10"
                    title={`Idioma de origen: ${languageLabel(sourceLanguage)}`}
                    aria-label={`Idioma de origen: ${languageLabel(sourceLanguage)}`}
                    aria-haspopup="listbox"
                    aria-expanded={languageMenu === "source"}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => { setLanguageQuery(""); setAddingLanguage(false); setLanguageMenu((menu) => (menu === "source" ? null : "source")); }}
                  >
                    {sourceLanguage.toUpperCase()}
                  </button>
                  <ArrowRight className="size-3 opacity-70" aria-hidden="true" />
                  <button
                    type="button"
                    data-language-chip=""
                    className="inline-flex h-5 min-w-[1.5rem] items-center justify-center rounded border border-white/30 px-1 text-[10px] font-bold leading-none hover:bg-white/10"
                    title={`Idioma de destino: ${languageLabel(targetLanguage)}`}
                    aria-label={`Idioma de destino: ${languageLabel(targetLanguage)}`}
                    aria-haspopup="listbox"
                    aria-expanded={languageMenu === "target"}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => { setLanguageQuery(""); setAddingLanguage(false); setLanguageMenu((menu) => (menu === "target" ? null : "target")); }}
                  >
                    {targetLanguage.toUpperCase()}
                  </button>
                </div>
              )}

              {mangaMode && geminiPage.pending && (
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-full bg-amber-400 px-2 py-0.5 text-[10px] font-semibold text-black hover:bg-amber-300"
                  title="Traducir esta página con Gemini 3.5 Flash-Lite"
                  aria-label="Traducir esta página con Gemini"
                  style={noDragRegionStyle}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => window.dispatchEvent(new Event("seelens:translate-page"))}
                >
                  <BookOpen className="size-3" />
                  Traducir página
                </button>
              )}

              {mangaMode && (
                <button
                  type="button"
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold text-white disabled:opacity-60 ${geminiPage.error ? "bg-red-500/90 hover:bg-red-400" : "bg-violet-500/90 hover:bg-violet-400"
                    }`}
                  title={
                    geminiPage.error
                      ? `${geminiPage.error} Pulsa para intentarlo otra vez.`
                      : geminiPage.tier === "quality"
                        ? `Esta página ya está traducida con ${geminiPage.model}.`
                        : "Si la traducción no quedó bien, pulsa para re-traducir esta página con Gemini 3.5 Flash."
                  }
                  aria-label="Re-traducir esta página con Gemini 3.5 Flash"
                  aria-busy={geminiPage.retranslating}
                  style={noDragRegionStyle}
                  disabled={geminiPage.retranslating || geminiPage.tier === "quality"}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => window.dispatchEvent(new Event("seelens:retranslate-hd"))}
                >
                  <Sparkles className={`size-3${geminiPage.retranslating ? " animate-spin" : ""}`} />
                  {geminiPage.retranslating
                    ? "Re-traduciendo…"
                    : geminiPage.error
                      ? "Falló · reintentar"
                      : geminiPage.tier === "quality"
                        ? "Re-traducida ✓"
                        : "Re-traducir"}
                </button>
              )}


              {phase === "setup" && (
                <Button size="sm" onClick={() => void start()} disabled={!supported || preparing} title="Iniciar grabacióndel área" style={noDragRegionStyle}>
                  <Circle className="size-3 fill-current" />{preparing ? "Preparando..." : "Grabar"}
                </Button>
              )}
              {phase === "selecting" && (
                <>
                  <span className="desktop-status">Preparando captura...</span>
                  <Button size="sm" variant="ghost" onClick={() => { cleanup(); setPhase("setup"); }} style={noDragRegionStyle}>Cancelar</Button>
                </>
              )}
              {phase === "countdown" && <span className="desktop-status">Empieza en {count}</span>}
              {phase === "recording" && (
                <>
                  <span className="desktop-status" aria-live="polite">
                    <span className={`size-2 rounded-full bg-live ${paused ? "" : "animate-blink"}`} />
                    {formatTime(elapsed)}
                  </span>
                  <Button size="icon" variant="ghost" onClick={togglePause} aria-label={paused ? "Reanudar grabación" : "Pausar grabación"} title={paused ? "Reanudar" : "Pausar"} style={noDragRegionStyle}>
                    {paused ? <Play className="size-4" /> : <Pause className="size-4" />}
                  </Button>
                  <Button size="sm" variant="destructive" onClick={stop} aria-label="Detener grabación" title="Detener" style={noDragRegionStyle}>
                    <Square className="size-3 fill-current" />Detener
                  </Button>
                </>
              )}
              {phase === "done" && (
                <>
                  <Button size="sm" onClick={download} disabled={!blob} style={noDragRegionStyle}><Download className="size-4" /> Guardar</Button>
                  <Button size="icon" variant="ghost" onClick={reset} aria-label="Nueva grabación" title="Nueva grabación" style={noDragRegionStyle}>
                    <RotateCcw className="size-4" />
                  </Button>
                </>
              )}
              
              <button
                type="button"
                className={`desktop-audio-settings-toggle${mangaMode ? " ring-2 ring-amber-400" : ""}`}
                data-audio-settings=""
                aria-label="Configuración de audio"
                aria-expanded={audioSettingsOpen}
                title="Configuración de audio"
                style={noDragRegionStyle}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={toggleAudioSettings}
              >
                <Settings2 className="size-4" />
              </button>

              <Button size="icon" variant="ghost" onClick={() => window.desktopBridge?.minimize()} aria-label="Minimizar ventana" title="Minimizar" style={noDragRegionStyle}>
                <Minus className="size-4" />
              </Button>
              <Button size="icon" variant="ghost" onClick={handleRequestClose} aria-label="Cerrar ventana" title="Cerrar" style={noDragRegionStyle}>
                <X className="size-4" />
              </Button>
            </div>
          </div>
        </header >

                {languageMenu && !mangaMode && (() => {
          const isSource = languageMenu === "source";
          const other = isSource ? targetLanguage : sourceLanguage;
          const current = isSource ? sourceLanguage : targetLanguage;
          const mine = isSource ? ocrLanguages : myTargets;
          const myList = (isSource && ocrLanguages.length === 0 ? [sourceLanguage] : mine).filter((code) => code !== other);
          const query = plainText(languageQuery.trim());
          const addable = addingLanguage
            ? allLanguages().filter(({ code, name }) => (
              code !== other
              && !mine.includes(code)
              && (!query || plainText(name).includes(query) || code.includes(query))
            ))
            : [];
          return (
            <div className="absolute inset-x-0 top-12 z-[100] flex justify-center bg-transparent px-2 pt-1.5 pointer-events-none">
              <div
                data-language-menu=""
                role="dialog"
                aria-label={isSource ? "Idioma de origen" : "Idioma de destino"}
                className="electron-interactive flex max-h-[calc(100vh-4rem)] w-64 flex-col rounded-xl border border-white/15 bg-zinc-900/95 p-1 text-xs text-white shadow-xl pointer-events-auto"
              >
                {addingLanguage ? (
                  <>
                    
                    <p className="px-2 pb-1 text-[10px] opacity-60">
                      {isSource
                        ? "Instala el reconocimiento de texto de tu idioma. Windows pedirá permiso de administrador."
                        : "Añade el idioma al que quieres traducir."}
                    </p>
                    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                      {addable.map(({ code, name }) => (
                        <button
                          key={code}
                          type="button"
                          disabled={isSource && installingLanguage !== null}
                          style={noDragRegionStyle}
                          onPointerDown={(event) => event.stopPropagation()}
                          className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left hover:bg-white/10 disabled:opacity-50"
                          onClick={() => {
                            if (isSource) {
                              void installLanguage(code);
                            } else {
                              setMyTargets((previous) => (previous.includes(code) ? previous : [...previous, code]));
                              setTargetLanguage(code);
                              setAddingLanguage(false);
                              setLanguageMenu(null);
                            }
                          }}
                        >
                          <span>{name}</span>
                          <span className="rounded bg-white/15 px-2 py-0.5 text-[10px] font-semibold">
                            {isSource ? (installingLanguage === code ? "Instalando…" : "Instalar") : "Añadir"}
                          </span>
                        </button>
                      ))}
 
                      
                    </div>
                    <div className="mt-1 border-t border-white/10 pt-1">
                      {isSource && (
                        <>
                          <button
                            type="button"
                            style={noDragRegionStyle}
                            onPointerDown={(event) => event.stopPropagation()}
                            className="w-full rounded-md px-2 py-1.5 text-left hover:bg-white/10"
                            onClick={() => window.desktopBridge?.openLanguageSettings()}
                          >
                            Abrir idiomas de Windows
                          </button>
                          <button
                            type="button"
                            style={noDragRegionStyle}
                            onPointerDown={(event) => event.stopPropagation()}
                            className="w-full rounded-md px-2 py-1.5 text-left hover:bg-white/10"
                            onClick={() => { setAddingLanguage(false); setLanguageMenu(null); setOfflineManagerOpen(true); }}
                          >
                            Paquetes de traducción offline
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        style={noDragRegionStyle}
                        onPointerDown={(event) => event.stopPropagation()}
                        className="w-full rounded-md px-2 py-1.5 text-left opacity-70 hover:bg-white/10"
                        onClick={() => { setAddingLanguage(false); setLanguageQuery(""); }}
                      >
                        ← Volver
                      </button>
                    </div>

                  </>
                ) : (
                  <>
                    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                      {myList.map((code) => {
                        const selected = current === code;
                        return (
                          <div key={code} className="flex items-center">
                            <button
                              type="button"
                              role="option"
                              aria-selected={selected}
                              className={`flex flex-1 items-center justify-between rounded-md px-2 py-1.5 text-left hover:bg-white/10 ${selected ? "bg-white/10 font-semibold" : ""}`}
                              onClick={() => {
                                if (isSource) setSourceLanguage(code);
                                else setTargetLanguage(code);
                                setLanguageMenu(null);
                              }}
                            >
                              <span>{languageLabel(code)}</span>
                              <span className="text-[10px] opacity-60">{code.toUpperCase()}</span>
                            </button>
                            {!isSource && myTargets.length > 1 && !selected && (
                              <button
                                type="button"
                                className="rounded-md px-2 py-1.5 opacity-50 hover:bg-white/10 hover:opacity-100"
                                title="Quitar de mi lista"
                                aria-label={`Quitar ${languageLabel(code)} de mi lista`}
                                onClick={() => setMyTargets((previous) => previous.filter((item) => item !== code))}
                              >
                                ×
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      className="mt-1 w-full rounded-md border-t border-white/10 px-2 py-1.5 text-left font-semibold hover:bg-white/10"
                      onClick={() => { setLanguageQuery(""); setAddingLanguage(true); }}
                    >
                      + Añadir idioma…
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })()}

        {audioSettingsOpen && (
          <div className="absolute inset-x-0 top-12 z-[100] flex justify-end bg-transparent px-2 pt-1.5 pointer-events-none">
            <div data-audio-settings="" className="electron-interactive w-72 max-h-[calc(100vh-4rem)] overflow-y-auto overscroll-contain rounded-xl border border-white/15 bg-zinc-900/95 p-3 text-white shadow-xl pointer-events-auto">
              <button
                type="button"
                className="desktop-audio-settings-option"
                aria-pressed={systemAudio}
                style={noDragRegionStyle}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => setSystemAudio((enabled) => !enabled)}
              >
                <Volume2 className="size-4" />
                <span>Audio del sistema</span>
                <span className="desktop-audio-settings-value">{systemAudio ? "Activado" : "Desactivado"}</span>
              </button>
              <button
                type="button"
                className="desktop-audio-settings-option"
                aria-pressed={mic}
                style={noDragRegionStyle}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => {
                  const enable = !mic;
                  setMic(enable);
                  setMicId(enable ? mics[0]?.deviceId || "default" : "");
                }}
              >
                <Mic className="size-4" />
                <span>Micrófono</span>
                <span className="desktop-audio-settings-value">{mic ? "Activado" : "Desactivado"}</span>
              </button>
              {phase !== "done" && (
                <button
                  type="button"
                  className="desktop-audio-settings-option"
                  aria-pressed={recordWithTranslation}
                  style={noDragRegionStyle}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => setRecordWithTranslation((enabled) => !enabled)}
                >
                  <Languages className="size-4" />
                  <span>Grabar con traducción</span>
                  <span className="desktop-audio-settings-value">{recordWithTranslation ? "Activado" : "Desactivado"}</span>
                </button>
              )}
              <button
                type="button"
                className="desktop-audio-settings-option"
                aria-pressed={mangaMode}
                style={noDragRegionStyle}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => setMangaMode((enabled) => !enabled)}
              >
                <BookOpen className="size-4" />
                <span>Modo manga</span>
                <span className="desktop-audio-settings-value">{mangaMode ? "Activado" : "Desactivado"}</span>
              </button>

              {mangaMode && (
                <select
                  aria-label="Idioma del manga"
                  className="desktop-translation-mode-select"
                  value={mangaLanguage}
                  style={noDragRegionStyle}
                  onPointerDown={(event) => event.stopPropagation()}
                  onChange={(event) => {
                    setMangaLanguage(event.target.value);
                    setAudioSettingsOpen(false);
                  }}
                >
                  <option value="ja">Japonés - Español</option>
                  <option value="en">Inglés - Español</option>
                  
                </select>
              )}

              <button
                type="button"
                className="desktop-audio-settings-option"
                aria-pressed={azureConfigured}
                style={noDragRegionStyle}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => {
                  setAudioSettingsOpen(false);
                  window.desktopBridge?.azureOpenKeyWindow?.();
                }}
              >
                <Zap className="size-4" />
                <span>Acelerar con Azure</span>
                <span className="desktop-audio-settings-value">{azureConfigured ? "Activado" : "Configurar"}</span>
              </button>

              <button
                type="button"
                className="desktop-audio-settings-option"
                aria-pressed={geminiConfigured}
                style={noDragRegionStyle}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => {
                  setAudioSettingsOpen(false);
                  window.desktopBridge?.geminiOpenKeyWindow?.();
                }}
              >
                <Sparkles className="size-4" />
                <span>Manga con IA (Gemini)</span>
                <span className="desktop-audio-settings-value">{geminiConfigured ? "Activado" : "Configurar"}</span>
              </button>
              <div className="desktop-audio-settings-heading">
                <span>Calidad</span>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="desktop-audio-settings-quality"
                  aria-pressed={quality === "720"}
                  style={noDragRegionStyle}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => setQuality("720")}
                >
                  HD (720p)
                </button>
                <button
                  type="button"
                  className="desktop-audio-settings-quality"
                  aria-pressed={quality === "1080"}
                  style={noDragRegionStyle}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => setQuality("1080")}
                >
                  Full HD (1080p)
                </button>
              </div>
              <label className="desktop-audio-settings-heading" htmlFor="desktop-translation-mode">
                <span>Modo de traducción</span>
              </label>
              <select
                id="desktop-translation-mode"
                aria-label="Modo de traducción"
                className="desktop-translation-mode-select"
                value={translationMode}
                style={noDragRegionStyle}
                onPointerDown={(event) => event.stopPropagation()}
                onChange={(event) => {
                  setTranslationMode(event.target.value as DesktopTranslationMode);
                  setAudioSettingsOpen(false);
                }}
              >
                <option value="auto">Automático</option>
                <option value="online">Online</option>
                <option value="offline">Offline</option>
              </select>
              <button
                type="button"
                className="desktop-audio-settings-option"
                style={noDragRegionStyle}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => {
                  setAudioSettingsOpen(false);
                  setOfflineManagerOpen(true);
                  setOfflineDownloadProgress(null);
                  void refreshOfflinePacks().catch((error: unknown) => {
                    console.error("No se pudieron cargar los paquetes Offline:", error);
                    toast.error("No se pudieron cargar los paquetes Offline.");
                  });
                }}
              >
                <Languages className="size-4" />
                <span>Gestionar idiomas offline</span>
              </button>
            </div>
          </div>
        )
        }
        {
          promoModal && (
            <div
              className="electron-interactive fixed inset-x-0 top-[56px] z-40 flex justify-center px-4"
              style={noDragRegionStyle}
            >
              <div className="w-full max-w-md rounded-xl border border-amber-500/40 bg-zinc-950/95 p-4 text-white shadow-2xl backdrop-blur-md">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-white">
                      {promoModal.title}
                    </h3>
                    {promoModal.description && (
                      <p className="mt-1 text-xs text-zinc-300">
                        {promoModal.description}
                      </p>
                    )}
                  </div>
                  <a
                    href={promoModal.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setPromoModal(null)}
                    onPointerDown={(e) => e.stopPropagation()}
                    className="shrink-0 rounded-md border border-zinc-700 bg-zinc-800/80 px-2.5 py-1 text-xs font-medium text-zinc-200 hover:bg-zinc-700 hover:text-white"
                    title="Cerrar"
                  >
                    Cerrar
                  </a>
                </div>
                {promoModal.hotmartUrl && (
                  <div className="mt-3 flex items-center justify-end">
                    <a
                      href={promoModal.hotmartUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setPromoModal(null)}
                      onPointerDown={(e) => e.stopPropagation()}
                      className="rounded-md border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/25"
                    >
                      {promoModal.hotmartCta || "Ver programa recomendado"}
                    </a>
                  </div>
                )}
              </div>
            </div>
          )
        }

        {
          showExitDonation && (
            <div
              className="electron-interactive fixed inset-0 z-50 flex items-center justify-center bg-black/55 px-4 backdrop-blur-xs"
              style={noDragRegionStyle}
            >
              <div className="w-full max-w-sm rounded-xl border border-rose-500/40 bg-zinc-950 p-5 text-white shadow-2xl">
                <div className="flex items-center gap-2 text-rose-400">
                  <Heart className="size-5 fill-rose-500/20" />
                  <h3 className="text-sm font-semibold text-white">
                    Te resultó útil SeeLens?
                  </h3>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-zinc-300">
                  SeeLens es 100 % gratuito y funciona sin internet. Si deseas puedes apoyar su desarrollo con un café en Ko-fi.
                </p>
                <div className="mt-4 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => window.desktopBridge?.close()}
                    onPointerDown={(e) => e.stopPropagation()}
                    className="rounded-md px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
                  >
                    Salir
                  </button>
                  <button
                    type="button"
                    onClick={handleKofiDonateClick}
                    onPointerDown={(e) => e.stopPropagation()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-rose-500 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-400"
                  >
                    <Heart className="size-3.5" />
                    Donar en Ko-fi
                  </button>

                </div>
              </div>
            </div>
          )
        }




        <AreaSelector
          stream={displayStream}
          quality={Number(quality)}
          onReady={areaCaptureReady}
          expanded={false}
          onToggleExpanded={() => undefined}
          desktopTranslationEnabled={desktopTranslationEnabled}
          recordWithTranslation={recordWithTranslation}
          translationMode={translationMode}
          frozenImageUrl={frozenSnapshot?.dataUrl ?? null}

        />
        {
          offlineManagerOpen && (
            <div
              className="electron-interactive absolute inset-0 z-[90] flex items-center justify-center bg-black/55 p-3"
              onPointerDown={(event) => event.stopPropagation()}
            >
              <section
                ref={offlineManagerCardRef}
                className="offline-language-manager w-full max-w-[410px] rounded-xl border border-white/15 bg-zinc-900 p-4 text-white shadow-2xl"
                aria-labelledby="offline-manager-title"
              >
                <h2 id="offline-manager-title" className="text-center text-base font-semibold">
                  Configuración inicial: Paquetes de idioma Offline
                </h2>
                <p className="mt-1 text-center text-xs text-zinc-300">
                  Descarga idiomas para traducir sin conexión a Internet.
                </p>
                <div className="mt-3 max-h-[190px] space-y-1 overflow-y-auto">
                  {offlinePacks.map((pack) => (
                    <div key={pack.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-white/5">
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-xs">
                        <input
                          type="checkbox"
                          checked={selectedOfflinePacks.includes(pack.id)}
                          disabled={offlineDownloading}
                          onChange={(event) => setSelectedOfflinePacks((selected) => (
                            event.target.checked
                              ? [...new Set([...selected, pack.id])]
                              : selected.filter((id) => id !== pack.id)
                          ))}
                        />
                        <span className="truncate">{pack.name}</span>
                        <span className="shrink-0 text-zinc-400">{pack.size}</span>
                      </label>
                      <span className="shrink-0 text-[10px] text-emerald-300">
                        {pack.downloaded ? "Descargado" : ""}
                      </span>
                      {pack.downloaded && (
                        <button
                          type="button"
                          className="shrink-0 rounded px-1.5 py-1 text-[10px] text-red-300 hover:bg-white/10"
                          disabled={offlineDownloading}
                          style={noDragRegionStyle}
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={() => void deleteOfflinePack(pack.id)}
                        >
                          Eliminar
                        </button>
                      )}
                    </div>
                  ))}
                  {offlinePacks.length === 0 && (
                    <p className="py-4 text-center text-xs text-zinc-400">Cargando paquetes...</p>
                  )}
                </div>
                {offlineDownloadProgress !== null && (
                  <div className="mt-2" aria-live="polite">
                    <div className="mb-1 flex justify-between text-xs text-zinc-300">
                      <span>{offlineDownloading ? "Descargando..." : "Progreso"}</span>
                      <span>{offlineDownloadProgress}%</span>
                    </div>
                    <div
                      className="h-2 overflow-hidden rounded-full bg-white/15"
                      role="progressbar"
                      aria-label="Progreso de descarga de paquetes Offline"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={offlineDownloadProgress}
                    >
                      <div className="h-full rounded-full bg-emerald-400 transition-[width]" style={{ width: `${offlineDownloadProgress}%` }} />
                    </div>
                  </div>
                )}
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  <Button
                    size="sm"
                    disabled={offlineDownloading || offlinePacks.length === 0}
                    style={noDragRegionStyle}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => void downloadSelectedOfflinePacks()}
                  >
                    {offlineDownloading ? "Descargando..." : "Descargar seleccionados"}
                  </Button>
                  {offlineSetupRequired ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={offlineDownloading}
                      style={noDragRegionStyle}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={() => finishOfflineSetup("online")}
                    >
                      Omitir por ahora (usar Online)
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={offlineDownloading}
                      style={noDragRegionStyle}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={() => setOfflineManagerOpen(false)}
                    >
                      Cerrar
                    </Button>
                  )}
                </div>
              </section>
            </div>
          )
        }
      </div >
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-background font-sans text-foreground">
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between px-6 py-5">
        <div className="flex items-center gap-2 font-semibold tracking-tight">
          <img src="/favicon.svg" alt="" className="size-7" />
          Mirror
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" aria-label="Cambiar tema" onClick={() => setDark((d) => !d)}>
            {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </Button>
        </div>
      </header>

      <main className={`mx-auto flex flex-1 flex-col items-center pb-10 pt-6 ${areaExpanded ? "fixed inset-0 z-50 w-full overflow-y-auto bg-background px-4 sm:px-6" : displayStream ? "w-[94%] px-1 sm:px-3" : "w-full max-w-5xl px-6"}`}>
        {phase === "setup" && (
          <>
            <h1 className="max-w-2xl text-center text-4xl font-semibold tracking-tight sm:text-5xl">Graba tu pantalla en segundos</h1>
            <p className="mt-4 max-w-xl text-center text-muted-foreground">Sin instalar nada, sin marcas de agua y sin lí­mites. Elige qué quieres grabar y pulsa el botón.</p>

            <section className="mt-10 w-full max-w-xl rounded-2xl border bg-card p-2 shadow-sm">
              <Row icon={<Volume2 className="size-4" />} title="Audio del sistema" desc="Sonido de la pestaí±a o de la pantalla">
                <Switch aria-label="Audio del sistema" checked={systemAudio} onCheckedChange={setSystemAudio} />
              </Row>
              <Row icon={<Mic className="size-4" />} title="Micrófono" desc="Graba tu voz mientras grabas">
                <Switch aria-label="Micrófono" checked={mic} onCheckedChange={(v) => void toggleMic(v)} />
              </Row>
              {mic && mics.length > 0 && (
                <div className="px-4 pb-3">
                  <Select value={micId} onValueChange={setMicId}>
                    <SelectTrigger className="w-full"><SelectValue placeholder="Elige un micrófono" /></SelectTrigger>
                    <SelectContent>
                      {mics.map((m, i) => (
                        <SelectItem key={m.deviceId || i} value={m.deviceId || `mic-${i}`}>{m.label || `Micrófono ${i + 1}`}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <Row icon={<Video className="size-4" />} title="Cámara web" desc="Burbuja flotante, arrástrala y cambia su tamaí±o">
                <Switch aria-label="Cámara web" checked={camera} onCheckedChange={(v) => void toggleCamera(v)} />
              </Row>
              <Row icon={<Crop className="size-4" />} title="Grabar área especí­fica" desc="Recuadro movible">
                <Switch aria-label="Grabar área especí­fica (Recuadro movible)" checked={area} onCheckedChange={setArea} />
              </Row>
              <Row icon={<Monitor className="size-4" />} title="Calidad de video" desc="Mayor calidad, archivos más grandes">
                <div className="flex rounded-lg bg-muted p-1 text-sm">
                  {(["720", "1080"] as const).map((q) => (
                    <button key={q} onClick={() => setQuality(q)} className={`rounded-md px-3 py-1 font-medium transition ${quality === q ? "bg-background shadow-sm" : "text-muted-foreground"}`}>{q}p</button>
                  ))}
                </div>
              </Row>
            </section>

            <Button
              onClick={() => void start()}
              disabled={!supported || preparing}
              className="mt-8 h-auto gap-3 rounded-full px-9 py-4 text-lg font-semibold shadow-glow transition hover:scale-[1.03]"
            >
              {area ? <Crop /> : <Circle className="fill-current" />}{preparing ? "Preparando..." : area ? "Elegir pantalla o ventana" : "Iniciar Grabación"}
            </Button>
            {!supported && <p className="mt-3 text-sm text-destructive">Tu navegador no permite grabar la pantalla. Usa Chrome, Edge o Firefox en una computadora.</p>}
            {camera && <p className="mt-3 text-xs text-muted-foreground">Consejo: para que la cámara aparezca en el video, comparte la pantalla completa o usa la ventana flotante.</p>}
            <Privacy />
          </>
        )}

        {phase === "selecting" && (
          <h1 className="text-center text-2xl font-semibold">Selecciona el área que quieres grabar</h1>
        )}

        {displayStream && phase !== "done" && (
          <AreaSelector stream={displayStream} quality={Number(quality)} onReady={areaCaptureReady} expanded={areaExpanded} onToggleExpanded={() => setAreaExpanded((current) => !current)} />
        )}

        {phase === "selecting" && (
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Button variant="outline" disabled={preparing} onClick={() => { cleanup(); setPhase("setup"); }}><X /> Cancelar</Button>
            <Button disabled={!areaReady || preparing} onClick={() => { if (displayStream) void beginRecording(displayStream); }}>
              <Circle className="fill-current" />{preparing ? "Preparando..." : "Iniciar Grabación"}
            </Button>
          </div>
        )}

        {phase === "countdown" && (
          <div className={`flex flex-col items-center justify-center ${displayStream ? "py-6" : "flex-1"}`}>
            <p className="text-muted-foreground">La grabaciónempieza en</p>
            <div key={count} className={`animate-pop mt-4 font-bold leading-none text-primary ${displayStream ? "text-6xl" : "text-[9rem]"}`}>{count}</div>
          </div>
        )}

        {phase === "recording" && (
          <div className={`flex flex-col items-center justify-center ${displayStream ? "py-6" : "flex-1"}`}>
            <div className="flex items-center gap-3 rounded-full border bg-card px-5 py-2 shadow-sm">
              <span className={`size-3 rounded-full bg-live ${paused ? "" : "animate-blink"}`} />
              <span className="text-sm font-medium">{paused ? "En pausa" : "Grabando"}</span>
            </div>
            <div className="mt-6 font-mono text-6xl font-semibold tabular-nums sm:text-7xl">{formatTime(elapsed)}</div>
            <div className="mt-10 flex gap-3">
              <Button size="lg" variant="secondary" onClick={togglePause} className="rounded-full px-6">
                {paused ? <><Play className="size-4" /> Reanudar</> : <><Pause className="size-4" /> Pausar</>}
              </Button>
              <Button size="lg" variant="destructive" onClick={stop} className="rounded-full px-6">
                <Square className="size-4 fill-current" /> Detener Grabación
              </Button>
            </div>
            <p className="mt-6 text-center text-xs text-muted-foreground">También puedes detenerla desde la barra Â«Dejar de compartirÂ» del navegador.</p>
          </div>
        )}

        {phase === "done" && (
          <div className="w-full max-w-3xl">
            <h2 className="text-center text-2xl font-semibold tracking-tight">Â¡Tu grabaciónestá lista!</h2>
            <p className="mt-1 text-center text-sm text-muted-foreground">{formatTime(elapsed)} Â· {sizeMb} MB Â· .{ext}</p>
            <video src={videoUrl} controls className="mt-6 aspect-video w-full rounded-2xl border bg-muted shadow-sm" />
            <div className="mt-6 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
              <div className="min-w-0">
                <Label htmlFor="fname" className="mb-2 block text-sm">Nombre del archivo</Label>
                <div className="flex items-center gap-2">
                  <Input id="fname" value={fileName} onChange={(e) => setFileName(e.target.value)} />
                  <span className="shrink-0 text-sm text-muted-foreground">.{ext}</span>
                </div>
              </div>
              <Button size="lg" onClick={download} className="shadow-glow"><Download className="size-4" /> Descargar Video</Button>
            </div>
            <div className="mt-4 flex justify-center">
              <Button variant="ghost" onClick={reset}><RotateCcw className="size-4" /> Grabar nuevo video</Button>
            </div>
            <Privacy />
          </div>
        )}
      </main>

      <LegalFooter />
      {camStream && phase !== "done" && <CameraBubble stream={camStream} />}
    </div>
  );
}

function Row({ icon, title, desc, children }: { icon: React.ReactNode; title: string; desc: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 rounded-xl px-4 py-3">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">{icon}</div>
        <div className="min-w-0">
          <p className="text-sm font-medium">{title}</p>
          <p className="text-xs text-muted-foreground">{desc}</p>
        </div>
      </div>
      {children}
    </div>
  );
}

function Privacy() {
  return (
    <p className="mx-auto mt-10 flex max-w-md items-start gap-2 text-center text-xs text-muted-foreground">
      <ShieldCheck className="size-4 shrink-0 text-primary" />
      Tus grabaciones se procesan localmente en tu navegador y nunca se suben a ningíºn servidor.
    </p>
  );
}

