/**
 * Voix côté webview : enregistrement micro (MediaRecorder) pour la dictée et
 * lecture des réponses via les voix système (SpeechSynthesis).
 */
import { useEffect, useState } from "react";

export function speechSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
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

/** Voix système disponibles (mises à jour quand le moteur les charge). */
export function useVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() =>
    speechSupported() ? window.speechSynthesis.getVoices() : [],
  );
  useEffect(() => {
    if (!speechSupported()) return;
    const load = () => setVoices(window.speechSynthesis.getVoices());
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", load);
  }, []);
  return voices;
}

/** Lit un texte à voix haute (coupe les réponses longues par phrases). */
export function speak(
  text: string,
  opts: { voiceName?: string | null; rate?: number; lang?: string } = {},
): boolean {
  if (!speechSupported() || !text.trim()) return false;
  const synth = window.speechSynthesis;
  synth.cancel();
  const clean = text.replace(/```[\s\S]*?```/g, " (bloc de code) ").trim();
  if (!clean) return false;
  const parts = clean.length > 800 ? (clean.match(/[^.!?…\n]+[.!?…\n]*/g) ?? [clean]) : [clean];
  const voice = opts.voiceName ? synth.getVoices().find((v) => v.name === opts.voiceName) : undefined;
  const rate = Math.min(2, Math.max(0.5, opts.rate ?? 1));
  const fallbackLang =
    (typeof document !== "undefined" ? document.documentElement.lang : "") || "fr";
  for (const part of parts) {
    const t = part.trim();
    if (!t) continue;
    const u = new SpeechSynthesisUtterance(t);
    if (voice) u.voice = voice;
    u.lang = voice?.lang || opts.lang || fallbackLang;
    u.rate = rate;
    synth.speak(u);
  }
  return true;
}

export function stopSpeaking(): void {
  if (speechSupported()) window.speechSynthesis.cancel();
}
