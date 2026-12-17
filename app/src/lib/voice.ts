/**
 * Voix côté interface : enregistrement micro (MediaRecorder) pour la dictée et
 * lecture à voix haute. Dans l'application Tauri, la lecture passe par les voix
 * système Windows (SAPI) via le backend ; dans un navigateur, par SpeechSynthesis.
 */
import { useEffect, useState } from "react";
import { api, isTauri } from "./api";

export interface VoiceOption {
  name: string;
  lang: string;
}

export function speechSupported(): boolean {
  if (typeof window === "undefined") return false;
  if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) return true;
  return "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
}

export function recordingSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof MediaRecorder !== "undefined"
  );
}

/** Type MIME d'enregistrement supporté par le moteur (ordre de préférence). */
export function pickRecorderMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c)) return c;
    } catch {
      /* isTypeSupported indisponible */
    }
  }
  return "";
}

/** Blob audio → base64 standard (sans préfixe data:). */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function browserVoices(): VoiceOption[] {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return [];
  return window.speechSynthesis.getVoices().map((v) => ({ name: v.name, lang: v.lang }));
}

/** Voix de lecture disponibles (voix système Windows ou SpeechSynthesis). */
export function useVoices(): VoiceOption[] {
  const [voices, setVoices] = useState<VoiceOption[]>(() => (isTauri() ? [] : browserVoices()));
  useEffect(() => {
    if (isTauri()) {
      let alive = true;
      void api
        .ttsListVoices()
        .then((list) => {
          if (alive) setVoices(list.map((v) => ({ name: v.name, lang: v.lang })));
        })
        .catch(() => {
          /* voix indisponibles : la liste reste vide */
        });
      return () => {
        alive = false;
      };
    }
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const load = () => setVoices(browserVoices());
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", load);
  }, []);
  return voices;
}

function normalizeForSpeech(text: string): string {
  return text.replace(/```[\s\S]*?```/g, " (bloc de code) ").trim();
}

function waitForVoices(synth: SpeechSynthesis, timeoutMs = 700): Promise<SpeechSynthesisVoice[]> {
  const now = synth.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      synth.removeEventListener("voiceschanged", finish);
      resolve(synth.getVoices());
    };
    synth.addEventListener("voiceschanged", finish);
    setTimeout(finish, timeoutMs);
  });
}

/**
 * Lit un texte à voix haute (coupe les réponses longues par phrases).
 * Renvoie `false` si la lecture n'a pas pu démarrer.
 */
export async function speak(
  text: string,
  opts: { voiceName?: string | null; rate?: number; lang?: string } = {},
): Promise<boolean> {
  const clean = normalizeForSpeech(text);
  if (!clean) return false;
  const rate = Math.min(2, Math.max(0.5, opts.rate ?? 1));
  if (isTauri()) {
    try {
      await api.ttsSpeak(clean, opts.voiceName ?? null, rate);
      return true;
    } catch {
      return false;
    }
  }
  if (!speechSupported()) return false;
  const synth = window.speechSynthesis;
  try {
    synth.cancel();
    synth.resume?.();
  } catch {
    /* moteur sans resume/cancel */
  }
  const voices = await waitForVoices(synth);
  const voice = opts.voiceName ? voices.find((v) => v.name === opts.voiceName) : undefined;
  const fallbackLang = (typeof document !== "undefined" ? document.documentElement.lang : "") || "fr";
  const parts = clean.length > 800 ? (clean.match(/[^.!?…\n]+[.!?…\n]*/g) ?? [clean]) : [clean];
  let queued = 0;
  for (const part of parts) {
    const t = part.trim();
    if (!t) continue;
    const u = new SpeechSynthesisUtterance(t);
    if (voice) u.voice = voice;
    u.lang = voice?.lang || opts.lang || fallbackLang;
    u.rate = rate;
    synth.speak(u);
    queued += 1;
  }
  return queued > 0;
}

export function stopSpeaking(): void {
  if (isTauri()) {
    void api.ttsStop().catch(() => {});
    return;
  }
  if (speechSupported()) window.speechSynthesis.cancel();
}
