/**
 * Dictée locale : Whisper (transformers.js / ONNX Runtime WASM) exécuté dans
 * la webview. Le modèle multilingue est téléchargé depuis Hugging Face au
 * premier usage (progression exposée dans un petit store observable), puis
 * conservé dans le cache du navigateur : la dictée fonctionne ensuite hors ligne.
 */
import { useEffect, useState } from "react";

export const WHISPER_MODEL = "Xenova/whisper-base";
export const WHISPER_MODEL_LABEL = "Whisper Base multilingue (~145 Mo)";

export type WhisperPhase = "idle" | "downloading" | "loading" | "ready" | "transcribing" | "error";

export interface WhisperStatus {
  phase: WhisperPhase;
  model: string;
  /** Progression du téléchargement (0 à 1), null si inconnue. */
  progress: number | null;
  /** Fichier en cours de téléchargement. */
  file?: string;
  /** Message d'erreur lisible le cas échéant. */
  message?: string;
}

let status: WhisperStatus = { phase: "idle", model: WHISPER_MODEL, progress: null };
const listeners = new Set<() => void>();

function publish(patch: Partial<WhisperStatus>): void {
  status = { ...status, ...patch };
  for (const fn of listeners) fn();
}

export function getWhisperStatus(): WhisperStatus {
  return status;
}

export function subscribeWhisper(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** État observable du modèle de dictée local (pour l'interface). */
export function useWhisperStatus(): WhisperStatus {
  const [s, setS] = useState<WhisperStatus>(getWhisperStatus);
  useEffect(() => {
    const off = subscribeWhisper(() => setS(getWhisperStatus()));
    setS(getWhisperStatus());
    return off;
  }, []);
  return s;
}

/** Réinitialise le store (tests). */
export function resetWhisperForTests(patch: Partial<WhisperStatus> = {}): void {
  pipelinePromise = null;
  pipe = null;
  publish({ phase: "idle", progress: null, file: undefined, message: undefined, ...patch });
}

type Transcriber = (
  audio: Float32Array,
  opts?: Record<string, unknown>,
) => Promise<{ text?: string }>;

interface PipelineModule {
  pipeline: (
    task: string,
    model: string,
    opts: Record<string, unknown>,
  ) => Promise<Transcriber>;
  env: { allowLocalModels: boolean; useBrowserCache: boolean };
}

let pipelinePromise: Promise<Transcriber> | null = null;
let pipe: Transcriber | null = null;

interface ProgressEvent {
  status?: string;
  file?: string;
  loaded?: number;
  total?: number;
}

function aggregateProgress(files: Map<string, { loaded: number; total: number }>): number | null {
  let loaded = 0;
  let total = 0;
  for (const f of files.values()) {
    loaded += f.loaded;
    total += f.total;
  }
  return total > 0 ? Math.min(1, loaded / total) : null;
}

/**
 * Charge (et télécharge au besoin) le modèle Whisper local. La promesse est
 * partagée : plusieurs appels simultanés ne déclenchent qu'un téléchargement.
 */
export async function prepareWhisper(): Promise<void> {
  if (pipe) {
    if (status.phase !== "ready") publish({ phase: "ready", progress: 1, message: undefined });
    return;
  }
  if (!pipelinePromise) {
    pipelinePromise = (async () => {
      publish({ phase: "downloading", progress: 0, file: undefined, message: undefined });
      const mod = (await import("@huggingface/transformers")) as unknown as PipelineModule;
      mod.env.allowLocalModels = false;
      mod.env.useBrowserCache = true;
      const files = new Map<string, { loaded: number; total: number }>();
      const transcriber = await mod.pipeline("automatic-speech-recognition", WHISPER_MODEL, {
        dtype: "q8",
        device: "wasm",
        progress_callback: (raw: unknown) => {
          const e = raw as ProgressEvent;
          if (!e || typeof e.file !== "string") return;
          if (e.status === "progress" || e.status === "done") {
            const total = e.total ?? files.get(e.file)?.total ?? 0;
            const loaded = e.loaded ?? (e.status === "done" ? total : 0);
            files.set(e.file, { loaded, total });
            publish({
              phase: "downloading",
              progress: aggregateProgress(files),
              file: e.file,
            });
          } else if (e.status === "ready") {
            publish({ phase: "loading", progress: 1 });
          }
        },
      });
      return transcriber;
    })();
  }
  try {
    pipe = await pipelinePromise;
    publish({ phase: "ready", progress: 1, file: undefined, message: undefined });
  } catch (e) {
    pipelinePromise = null;
    const message = e instanceof Error ? e.message : String(e);
    publish({ phase: "error", progress: null, message });
    throw e;
  }
}

/** Convertit un code BCP 47 (`fr-FR`) en langue Whisper (`french`). */
export function whisperLanguage(lang?: string | null): string | null {
  if (!lang) return null;
  const base = lang.toLowerCase().split(/[-_]/)[0] ?? "";
  const map: Record<string, string> = {
    fr: "french",
    en: "english",
    es: "spanish",
    de: "german",
    it: "italian",
    pt: "portuguese",
    nl: "dutch",
    ru: "russian",
    zh: "chinese",
    ja: "japanese",
    ko: "korean",
    ar: "arabic",
    pl: "polish",
    tr: "turkish",
    sv: "swedish",
    uk: "ukrainian",
    hi: "hindi",
  };
  return map[base] ?? null;
}

/** Décode un enregistrement (webm/opus, mp4, ogg…) en mono 16 kHz. */
export async function decodeAudioMono16k(blob: Blob, targetRate = 16000): Promise<Float32Array> {
  const bytes = await blob.arrayBuffer();
  const w = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  if (!Ctor || typeof OfflineAudioContext === "undefined") {
    throw new Error("décodage audio indisponible dans ce moteur");
  }
  const ctx = new Ctor();
  try {
    const decoded = await ctx.decodeAudioData(bytes.slice(0));
    if (decoded.sampleRate === targetRate && decoded.numberOfChannels === 1) {
      return new Float32Array(decoded.getChannelData(0));
    }
    const length = Math.max(1, Math.ceil(decoded.duration * targetRate));
    const offline = new OfflineAudioContext(1, length, targetRate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start();
    const rendered = await offline.startRendering();
    return new Float32Array(rendered.getChannelData(0));
  } finally {
    void ctx.close?.();
  }
}

/** Transcrit un enregistrement audio avec Whisper local. */
export async function transcribeLocal(blob: Blob, lang?: string | null): Promise<string> {
  const audio = await decodeAudioMono16k(blob);
  if (!audio.length) throw new Error("enregistrement vide");
  await prepareWhisper();
  if (!pipe) throw new Error("modèle de dictée indisponible");
  publish({ phase: "transcribing", message: undefined });
  try {
    const language = whisperLanguage(lang);
    const out = await pipe(audio, {
      task: "transcribe",
      chunk_length_s: 30,
      stride_length_s: 5,
      ...(language ? { language } : {}),
    });
    publish({ phase: "ready", progress: 1, file: undefined, message: undefined });
    return (out.text ?? "").trim();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    publish({ phase: "error", message });
    throw e;
  }
}

/** Libellé court de l'état courant (barre d'état, composer). */
export function whisperPhaseLabelKey(s: WhisperStatus): string {
  switch (s.phase) {
    case "downloading":
      return "voice.whisperDownloading";
    case "loading":
      return "voice.whisperLoading";
    case "ready":
      return "voice.whisperReady";
    case "transcribing":
      return "voice.whisperTranscribing";
    case "error":
      return "voice.whisperError";
    default:
      return "voice.whisperIdle";
  }
}
