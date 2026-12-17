/**
 * Polices personnalisées importées par l'utilisateur : stockées localement
 * (localStorage, base64 du fichier) et enregistrées dans `document.fonts` via
 * la FontFace API pour être utilisables comme police d'interface ou de code.
 */

export interface CustomFont {
  id: string;
  /** Nom lisible affiché dans les listes. */
  name: string;
  /** Nom de famille CSS enregistré auprès de FontFace. */
  family: string;
  /** Contenu du fichier en base64 (éventuellement vide en environnement simulé). */
  data: string;
  sizeBytes: number;
}

const STORAGE_KEY = "confluo.customFonts";
const MAX_FONTS = 12;
/** Préfixe des valeurs `fontUi` / `fontMono` désignant une police personnalisée. */
export const CUSTOM_FONT_PREFIX = "custom:";

let cache: CustomFont[] | null = null;
const registered = new Set<string>();

/** Charge la liste depuis le stockage local (mise en cache mémoire). */
export function loadCustomFonts(): CustomFont[] {
  if (cache) return cache;
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) {
      cache = [];
      return cache;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      cache = [];
      return cache;
    }
    const out: CustomFont[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      if (typeof o.id !== "string" || typeof o.name !== "string" || typeof o.family !== "string") continue;
      out.push({
        id: o.id,
        name: o.name,
        family: o.family,
        data: typeof o.data === "string" ? o.data : "",
        sizeBytes: typeof o.sizeBytes === "number" ? o.sizeBytes : 0,
      });
    }
    cache = out.slice(0, MAX_FONTS);
    return cache;
  } catch {
    cache = [];
    return cache;
  }
}

/** Enregistre la liste (mémoire + stockage local). */
export function saveCustomFonts(list: CustomFont[]): void {
  cache = list.slice(0, MAX_FONTS);
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // stockage indisponible : la liste reste en mémoire pour la session
  }
}

/** Construit une entrée de police personnalisée à partir du fichier importé. */
export function makeCustomFont(name: string, base64: string, sizeBytes: number): CustomFont {
  const slug = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const id = `${slug || "police"}-${Math.random().toString(36).slice(2, 6)}`;
  const clean = name.trim().slice(0, 48) || "Police";
  return {
    id,
    name: clean,
    family: `Confluo Custom ${id}`,
    data: base64,
    sizeBytes,
  };
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** Enregistre les polices auprès de `document.fonts` (idempotent). */
export async function registerCustomFonts(fonts: CustomFont[] = loadCustomFonts()): Promise<void> {
  if (typeof document === "undefined" || typeof FontFace === "undefined" || !("fonts" in document)) {
    return;
  }
  for (const font of fonts) {
    if (!font.data || registered.has(font.family)) continue;
    try {
      const face = new FontFace(font.family, base64ToBytes(font.data).buffer as ArrayBuffer);
      await face.load();
      document.fonts.add(face);
      registered.add(font.family);
    } catch {
      // police illisible : ignorée, la police par défaut reste appliquée
    }
  }
}

/** Pile CSS d'une police personnalisée (`custom:<id>`), ou `null`. */
export function customFontStack(name: string): string | null {
  if (!name.startsWith(CUSTOM_FONT_PREFIX)) return null;
  const id = name.slice(CUSTOM_FONT_PREFIX.length);
  const font = loadCustomFonts().find((f) => f.id === id);
  if (!font) return null;
  return `"${font.family}", "Inter Variable", system-ui, sans-serif`;
}

/** Réinitialise le cache mémoire (tests). */
export function resetCustomFontsCache(): void {
  cache = null;
  registered.clear();
}
