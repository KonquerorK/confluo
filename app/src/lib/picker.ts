/**
 * Sélecteurs natifs de fichiers et de dossiers (explorateur du système via le
 * plugin Tauri `dialog`). Hors Tauri (navigateur, tests), renvoie `null`.
 */
import { isTauri } from "./api";

export interface PickFileOptions {
  title?: string;
  /** Filtres d'extension, ex. `{ name: "GGUF", extensions: ["gguf"] }`. */
  filters?: { name: string; extensions: string[] }[];
}

export async function pickFile(opts: PickFileOptions = {}): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      multiple: false,
      directory: false,
      title: opts.title,
      filters: opts.filters,
    });
    return typeof selected === "string" ? selected : null;
  } catch {
    return null;
  }
}

export async function pickFiles(opts: PickFileOptions = {}): Promise<string[]> {
  if (!isTauri()) return [];
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      multiple: true,
      directory: false,
      title: opts.title,
      filters: opts.filters,
    });
    if (Array.isArray(selected)) return selected.filter((x): x is string => typeof x === "string");
    return typeof selected === "string" ? [selected] : [];
  } catch {
    return [];
  }
}

export async function pickFolder(title?: string): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({ multiple: false, directory: true, title });
    return typeof selected === "string" ? selected : null;
  } catch {
    return null;
  }
}
