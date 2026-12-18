import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { isTauri } from "./api";
import type { ContentBlock } from "./contract";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/**
 * Téléchargement d'un texte (bloc de code, réponse, export) sans réseau.
 * Dans l'application Tauri, le fichier est écrit dans Téléchargements avec le
 * nom proposé (l'attribut `download` n'est pas fiable dans WebView2) ; dans un
 * navigateur, on passe par un lien Blob. Renvoie le chemin écrit ou null.
 */
export async function downloadText(filename: string, text: string, mime: string): Promise<string | null> {
  if (isTauri()) {
    const { api } = await import("./api");
    return api.saveDownload(filename, text);
  }
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}

/** Nom de fichier sûr à partir d'un titre. */
export function safeFilename(title: string): string {
  const base = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9-_ ]+/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60);
  return base || "conversation";
}

export function textOf(content: readonly ContentBlock[]): string {
  return content
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n\n");
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Formatte une durée en secondes lisible : « 3,2 s », « 1 min 4 s ». */
export function formatDuration(ms: number, locale = "fr"): string {
  const s = ms / 1000;
  if (s < 60) return `${s.toLocaleString(locale, { maximumFractionDigits: 1 })} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s % 60)} s`;
}

export function formatCount(n: number, locale = "fr"): string {
  return n.toLocaleString(locale);
}

const VERBATIM_UNC = "\\\\?\\UNC\\";
const VERBATIM = "\\\\?\\";

/** Retire le préfixe verbatim Windows `\\?\` (et convertit `\\?\UNC\`). */
export function cleanWindowsPath(path: string): string {
  if (path.startsWith(VERBATIM_UNC)) return "\\\\" + path.slice(VERBATIM_UNC.length);
  if (path.startsWith(VERBATIM)) return path.slice(VERBATIM.length);
  return path;
}
