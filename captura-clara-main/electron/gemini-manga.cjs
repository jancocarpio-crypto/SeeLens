// ==========================================
// ARCHIVO: electron/gemini-manga.cjs  (v7 · Re-traducir sin copiar la traducción anterior)
// Motor multimodal (Gemini) EXCLUSIVO del Modo Manga:
// OCR + agrupación de globos + traducción contextual en una sola llamada.
// Si no hay clave, está en pausa o falla, devuelve { handled: false } y el
// renderer sigue con la cadena de siempre (Windows OCR + Azure/Google/...).
// ==========================================
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { app, net, safeStorage } = require("electron");

const GEMINI_SIGNUP_URL = "https://aistudio.google.com/apikey";
const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
// Modo híbrido:
//  - "fast": modelo barato y rápido para el escaneo automático de cada página.
//  - "quality": modelo más capaz, solo cuando pulsas "Re-traducir HD".
// Cada lista se prueba en orden; si Google retira un modelo (HTTP 404) se salta al siguiente.
const MODEL_TIERS = {
  // Traducción normal: SOLO Flash-Lite. Si falla, se usa el OCR de Windows.
  fast: ["gemini-3.5-flash-lite"],
  // Solo cuando el usuario pulsa "Re-traducir".
  quality: ["gemini-3.5-flash"],
};
const ALL_MODELS = [...new Set([...MODEL_TIERS.fast, ...MODEL_TIERS.quality])];
const retiredModels = new Set();
const GEMINI_TIMEOUT_MS = 45000; // el modo HD razona más y puede tardar
// Tipos de texto que NO se tapan (las onomatopeyas dibujadas suelen ser parte del arte).
const DROP_KINDS = new Set(["sfx"]);
const LANGUAGE_NAMES = { ja: "Japanese", en: "English", ko: "Korean", zh: "Chinese" };
const RESULT_CACHE_LIMIT = 60;
const CONTEXT_LIMIT = 16;

let settings = null; // null = sin leer · false = sin clave · { key }
const cooldownUntil = { fast: 0, quality: 0 };
let lastError = "";
const resultCache = new Map();
let chapterContext = []; // { page, original, translation }: últimas frases traducidas (nombres y tono)

// ---------- Ajustes (la clave se guarda cifrada con safeStorage, igual que la de Azure) ----------
function settingsFile() {
  return path.join(app.getPath("userData"), "gemini-manga.json");
}

function loadSettings() {
  if (settings !== null) return settings;
  settings = false;
  try {
    const stored = JSON.parse(fs.readFileSync(settingsFile(), "utf8"));
    if (stored?.key && safeStorage.isEncryptionAvailable()) {
      settings = {
        key: safeStorage.decryptString(Buffer.from(stored.key, "base64")),
      };
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("[Seelens] No se pudieron leer los ajustes de Gemini:", error.message);
  }
  return settings;
}

function persist(key) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("El cifrado seguro del sistema no está disponible; no se guardó la clave.");
  }
  const encrypted = safeStorage.encryptString(key).toString("base64");
  fs.writeFileSync(settingsFile(), JSON.stringify({ key: encrypted }), { encoding: "utf8", mode: 0o600 });
  settings = { key };
}

function modelFor(tier) {
  return MODEL_TIERS[tier].find((model) => !retiredModels.has(model)) ?? null;
}
function displayLabelFor(tier) {
  const model = modelFor(tier);
  if (!model) return "-";
  return tier === "fast" ? "Básico" : "FULL";
}


function clearKey() {
  try {
    fs.unlinkSync(settingsFile());
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("[Seelens] No se pudo borrar la clave de Gemini:", error.message);
  }
  settings = false;
  cooldownUntil.fast = 0;
  cooldownUntil.quality = 0;
  lastError = "";
  resultCache.clear();
}

function status() {
  const current = loadSettings();
  return {
    configured: Boolean(current),
    model: current ? `${displayLabelFor("fast")} + HD ${displayLabelFor("quality")}` : "",
    fastModel: modelFor("fast") ?? "",
    qualityModel: modelFor("quality") ?? "",
    coolingDown: cooldownUntil.fast > Date.now(),
    lastError,
  };
}

function resetContext() {
  chapterContext = [];
  resultCache.clear();
}

// ---------- Red ----------
async function geminiFetch(url, options, timeoutMs = GEMINI_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await net.fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      const timeoutError = new Error("Gemini superó el tiempo de espera.");
      timeoutError.timeout = true;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function geminiHttpError(response) {
  let detail = "";
  try {
    const body = await response.json();
    detail = String(body?.error?.message ?? "");
  } catch {
    // cuerpo vacío o no JSON
  }
  const error = new Error(`Gemini respondió con HTTP ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ""}`);
  error.status = response.status;
  error.invalidKey = /api key|API_KEY/i.test(detail) || response.status === 401 || response.status === 403;
  return error;
}

function cooldownFor(error) {
  if (error?.invalidKey) return 30 * 60 * 1000;
  if (error?.status === 429) return 60 * 1000;
  if (error?.badOutput) return 5 * 1000;
  return 30 * 1000;
}

// ---------- Prueba de la clave ----------
async function saveKey(rawKey) {
  // Quita espacios o saltos de línea que se cuelen al copiar.
  const key = typeof rawKey === "string" ? rawKey.replace(/\s+/g, "") : "";
  // Acepta el formato clásico (AIza…) y el nuevo (con puntos, p. ej. AQ.…).
  if (!/^[\w.\-]{20,300}$/.test(key)) {
    return { ok: false, message: "La clave no parece válida. Cópiala completa desde Google AI Studio." };
  }
  for (const model of ALL_MODELS) {
    try {
      const response = await geminiFetch(`${GEMINI_ENDPOINT}/${model}`, {
        method: "GET",
        headers: { "x-goog-api-key": key },
      }, 8000);
      if (response.status === 404) {
        retiredModels.add(model); // modelo retirado: probar el siguiente
        continue;
      }
      if (!response.ok) {
        const error = await geminiHttpError(response);
        if (error.invalidKey || response.status === 400) {
          return { ok: false, message: "Google rechazó la clave. Revisa que sea una clave de la API de Gemini." };
        }
        if (response.status === 429) return { ok: false, message: "Google pidió esperar un momento. Inténtalo en un minuto." };
        return { ok: false, message: error.message };
      }
      persist(key);
      cooldownUntil.fast = 0;
      cooldownUntil.quality = 0;
      lastError = "";
      resultCache.clear();
      return {
        ok: true,
        message: `Clave válida. Normal: ${displayLabelFor("fast")} · Re-traducir HD: ${displayLabelFor("quality")}`,
      };
    } catch (error) {
      if (error.message?.includes("cifrado")) return { ok: false, message: error.message };
      return { ok: false, message: "No se pudo conectar con Google. Revisa tu conexión." };
    }
  }
  return { ok: false, message: "Ninguno de los modelos configurados está disponible para esta clave." };
}

// ---------- Utilidades de imagen ----------
function pngSize(bytes) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(signature)) throw new Error("La imagen no es un PNG válido.");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

// ---------- Prompt y esquema ----------
const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    bubbles: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          box_2d: { type: "ARRAY", items: { type: "INTEGER" } },
          kind: { type: "STRING", enum: ["dialogue", "thought", "narration", "sign", "sfx"] },
          original: { type: "STRING" },
          translation: { type: "STRING" },
        },
        required: ["box_2d", "kind", "original", "translation"],
        propertyOrdering: ["box_2d", "kind", "original", "translation"],
      },
    },
  },
  required: ["bubbles"],
};

function buildPrompt(language, tier = "fast", pageHash = "") {
  const languageName = LANGUAGE_NAMES[language] ?? "the original language";
  const readingOrder = language === "ja" || language === "zh"
    ? "right-to-left panels, top-to-bottom; inside a bubble, vertical columns are read top-to-bottom and right-to-left"
    : "left-to-right panels, top-to-bottom";
  // Nunca se manda como "contexto" la traducción anterior de ESTA misma página:
  // si no, al re-traducir el modelo la copiaba y el resultado salía casi igual.
  const previous = chapterContext.filter((item) => item.page !== pageHash);
  const context = previous.length
    ? `\nPrevious lines of OTHER pages of this chapter (only for consistency of names, gender and tone; do NOT output them):\n${previous.map((item) => `- ${item.original} => ${item.translation}`).join("\n")}\n`
    : "";
  return `You are a professional manga/comic translator and letterer. The image is a screenshot of a ${languageName} manga/comic page (it may be cropped).
Tasks:
1. Find every speech bubble, thought bubble, narration box and caption that contains ${languageName} text.
2. Treat each bubble/box as ONE unit: join all of its lines into a single string in reading order (${readingOrder}). Never split one bubble into several entries and never merge two different bubbles.
3. Fix obvious recognition errors using context, then translate each unit into natural, colloquial Latin American Spanish, as a real scanlation would. Use the whole page to infer who is speaking, omitted subjects, gender and tone. Keep names, honorifics (-san, -kun, senpai...) and terms consistent.
4. Return the units in reading order.
5. box_2d is [ymin, xmin, ymax, xmax] normalized to 0-1000, enclosing ALL the TEXT of that unit: every letter of every line, including word fragments split with a hyphen across lines (e.g. "BUSINES-S"). Do not include the balloon tail, the balloon outline or the whole panel. When unsure, make the box slightly larger rather than cutting letters.
6. kind: "dialogue", "thought", "narration", "sign" (text drawn on objects/signs) or "sfx" (sound effects drawn as art).
Ignore page numbers, watermarks, website logos and scanlation credits. If there is no text, return {"bubbles": []}.${tier === "quality" ? `
This is a SECOND, HIGHER-QUALITY PASS: the reader was not happy with a quick machine translation of this page. Work like a senior scanlation translator:
- Look very carefully for small, rotated, handwritten, stylized or overlapping text, text outside bubbles and bubbles split across panels; double-check every reading and that each box really encloses its text.
- Work out who says each line and their relationship, and give every character a consistent voice (formal/informal "tú"/"usted", slang, age, personality).
- Translate meaning and intent, not word by word: rewrite stiff or literal phrasing into what a native Latin American Spanish speaker would really say; adapt jokes, puns, insults and idioms.
- The translation MUST fit inside the original bubble: keep each unit about as long as the original text allows (use box_2d as the available space). Prefer short, punchy wording over long explanations; never add words that are not needed.` : ""}${context}`;
}

function generationConfigFor(model, tier) {
  const base = { responseMimeType: "application/json", responseSchema: RESPONSE_SCHEMA, maxOutputTokens: 8192 };
  // Escaneo normal: lo más rápido posible. Re-traducir HD: razona más la página difícil.
  return { ...base, thinkingConfig: { thinkingLevel: tier === "quality" ? "low" : "minimal" } };
}

const SAFETY_SETTINGS = [
  "HARM_CATEGORY_HARASSMENT",
  "HARM_CATEGORY_HATE_SPEECH",
  "HARM_CATEGORY_SEXUALLY_EXPLICIT",
  "HARM_CATEGORY_DANGEROUS_CONTENT",
].map((category) => ({ category, threshold: "BLOCK_ONLY_HIGH" }));

// ---------- Interpretar la respuesta ----------
function parseBubbles(payload, width, height, language) {
  if (payload?.promptFeedback?.blockReason) {
    const error = new Error(`Gemini bloqueó la imagen (${payload.promptFeedback.blockReason}).`);
    error.badOutput = true;
    throw error;
  }
  const candidate = payload?.candidates?.[0];
  const raw = (candidate?.content?.parts ?? []).map((part) => part?.text ?? "").join("").trim();
  if (!raw) {
    const error = new Error(`Gemini no devolvió texto (${candidate?.finishReason ?? "sin motivo"}).`);
    error.badOutput = true;
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    const error = new Error("Gemini devolvió un JSON no válido.");
    error.badOutput = true;
    throw error;
  }
  const bubbles = Array.isArray(parsed) ? parsed : parsed?.bubbles;
  if (!Array.isArray(bubbles)) {
    const error = new Error("Gemini devolvió una lista de globos no válida.");
    error.badOutput = true;
    throw error;
  }

  const lines = [];
  for (const bubble of bubbles) {
    if (!bubble || typeof bubble.original !== "string" || typeof bubble.translation !== "string") continue;
    if (DROP_KINDS.has(bubble.kind)) continue;
    const box = bubble.box_2d;
    if (!Array.isArray(box) || box.length !== 4 || !box.every((value) => Number.isFinite(Number(value)))) continue;
    let [ymin, xmin, ymax, xmax] = box.map((value) => Math.min(1000, Math.max(0, Number(value))));
    if (ymax < ymin) [ymin, ymax] = [ymax, ymin];
    if (xmax < xmin) [xmin, xmax] = [xmax, xmin];
    const rect = {
      x: Math.round((xmin / 1000) * width),
      y: Math.round((ymin / 1000) * height),
      width: Math.round(((xmax - xmin) / 1000) * width),
      height: Math.round(((ymax - ymin) / 1000) * height),
    };
    if (rect.width < 4 || rect.height < 4) continue;
    const original = bubble.original.replace(/\s+/gu, language === "ja" || language === "zh" ? "" : " ").trim();
    const translation = bubble.translation.replace(/\s+/gu, " ").trim();
    if (!original || !translation) continue;
    lines.push({ text: original, rect, block: true, translatedText: translation, kind: bubble.kind });
  }
  return lines;
}

function rememberContext(lines, pageHash) {
  // Si la página ya estaba en el contexto (por ejemplo, la versión rápida), se reemplaza.
  chapterContext = chapterContext.filter((item) => item.page !== pageHash);
  for (const line of lines) {
    if (line.kind === "sign") continue;
    chapterContext.push({ page: pageHash, original: line.text.slice(0, 120), translation: line.translatedText.slice(0, 160) });
  }
  if (chapterContext.length > CONTEXT_LIMIT) chapterContext = chapterContext.slice(-CONTEXT_LIMIT);
}

async function callGemini(model, tier, key, base64, language, pageHash) {
  const body = {
    contents: [{
      role: "user",
      parts: [
        { inlineData: { mimeType: "image/png", data: base64 } },
        { text: buildPrompt(language, tier, pageHash) },
      ],
    }],
    generationConfig: generationConfigFor(model, tier),
    safetySettings: SAFETY_SETTINGS,
  };
  const response = await geminiFetch(`${GEMINI_ENDPOINT}/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify(body),
  }, tier === "quality" ? GEMINI_TIMEOUT_MS : 20000);
  if (!response.ok) throw await geminiHttpError(response);
  return response.json();
}

// ---------- Punto de entrada ----------
// language: idioma del modo manga ("ja", "en"...) o null si el modo manga está apagado.
// options.quality = true → "Re-traducir" con el modelo de calidad.
// options.manual = false → escaneo automático: NUNCA llama a Gemini (no gasta cuota);
//   solo devuelve la página si ya estaba en caché, o { reason: "needs-click" }.
async function translateMangaPage(dataUrl, language, options = {}) {
  const tier = options?.quality === true ? "quality" : "fast";
  if (!language) return { handled: false, reason: "manga-off" };
  const current = loadSettings();
  if (!current) return { handled: false, reason: "no-key" };
  const match = typeof dataUrl === "string" ? /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl) : null;
  if (!match || match[1].length > 20 * 1024 * 1024) return { handled: false, reason: "imagen no válida" };

  const base64 = match[1];
  try {
    const { width, height } = pngSize(Buffer.from(base64.slice(0, 64), "base64"));
    const hash = `${language}:${createHash("sha256").update(base64).digest("hex")}`;
    // Si esta página ya se re-tradujo en HD, el escaneo normal reutiliza esa versión.
    const cached = resultCache.get(`quality:${hash}`) ?? (tier === "fast" ? resultCache.get(`fast:${hash}`) : undefined);
    if (cached) return cached;
    // Escaneo automático: Gemini solo se usa cuando el usuario lo pide.
    if (options?.manual === false && tier === "fast") return { handled: false, reason: "needs-click" };
    // La pausa tras un error solo afecta a lo que pide el usuario (nunca cambia la página sola).
    if (cooldownUntil[tier] > Date.now()) {
      return { handled: false, reason: `en pausa ${Math.ceil((cooldownUntil[tier] - Date.now()) / 1000)} s (${lastError})` };
    }

    let model = modelFor(tier);
    if (!model) throw new Error("No queda ningún modelo disponible en la lista.");
    let payload;
    for (;;) {
      try {
        payload = await callGemini(model, tier, current.key, base64, language, hash);
        break;
      } catch (error) {
        // 404 = modelo retirado (se descarta) · 503/429 = saturado (se prueba otro solo esta vez)
        const overloaded = error?.status === 503 || error?.status === 429;
        if (error?.status !== 404 && !overloaded) throw error;
        if (error?.status === 404) retiredModels.add(model);
        const available = MODEL_TIERS[tier].filter((name) => !retiredModels.has(name));
        const nextModel = available[available.indexOf(model) + 1];
        if (!nextModel) throw error;
        console.warn(`[Seelens] ${model} no respondió (${error.status}); probando ${nextModel}.`);
        model = nextModel;
      }
    }

    const lines = parseBubbles(payload, width, height, language);
    rememberContext(lines, hash);
    const result = {
      handled: true,
      engine: "gemini",
      tier,
      model,
      imageWidth: width,
      imageHeight: height,
      sourceLanguage: language,
      lines: lines.map(({ kind, ...line }) => line),
    };
    resultCache.set(`${tier}:${hash}`, result);
    while (resultCache.size > RESULT_CACHE_LIMIT) resultCache.delete(resultCache.keys().next().value);
    lastError = "";
    console.log(`[Seelens] Gemini ${tier} (${model}) leyó y tradujo ${lines.length} globos`);
    return result;
  } catch (error) {
    lastError = error?.timeout ? "tiempo de espera agotado" : String(error?.message ?? error).slice(0, 160);
    cooldownUntil[tier] = Date.now() + cooldownFor(error);
    console.warn(`[Seelens] Gemini ${tier} falló: ${lastError}`);
    return { handled: false, reason: lastError };
  }
}

module.exports = {
  GEMINI_SIGNUP_URL,
  translateMangaPage,
  saveKey,
  clearKey,
  status,
  resetContext,
  _parseBubbles: parseBubbles, // solo para pruebas
};
