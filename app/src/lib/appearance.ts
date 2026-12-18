/**
 * Application en direct des réglages d'apparence (variables CSS + attributs
 * `data-theme` / `data-density` sur <html>). Polices 100 % locales (@fontsource).
 */
import type { AppearanceSettings, CustomPalette, Theme } from "./contract";
import { customFontStack } from "./customFonts";

export interface FontOption {
  /** Nom persisté dans les réglages. */
  name: string;
  /** Pile CSS effective. */
  stack: string;
}

export const UI_FONTS: FontOption[] = [
  { name: "Inter", stack: '"Inter Variable", "Segoe UI", system-ui, sans-serif' },
  { name: "Geist", stack: '"Geist Variable", "Segoe UI", system-ui, sans-serif' },
  { name: "IBM Plex Sans", stack: '"IBM Plex Sans Variable", "Segoe UI", system-ui, sans-serif' },
  { name: "Source Sans 3", stack: '"Source Sans 3 Variable", "Segoe UI", system-ui, sans-serif' },
  { name: "Système", stack: 'system-ui, "Segoe UI", -apple-system, sans-serif' },
];

export const MONO_FONTS: FontOption[] = [
  { name: "JetBrains Mono", stack: '"JetBrains Mono Variable", "Cascadia Mono", Consolas, monospace' },
  { name: "Geist Mono", stack: '"Geist Mono Variable", "Cascadia Mono", Consolas, monospace' },
  { name: "IBM Plex Mono", stack: '"IBM Plex Mono", "Cascadia Mono", Consolas, monospace' },
  { name: "Fira Code", stack: '"Fira Code Variable", "Cascadia Mono", Consolas, monospace' },
  { name: "Système", stack: 'ui-monospace, "Cascadia Mono", Consolas, monospace' },
];

/** Palette d'accents proposée (la première est l'accent Confluo par défaut). */
export const ACCENTS = [
  "#f2622e",
  "#e5484d",
  "#e9a23b",
  "#3fb67a",
  "#12a594",
  "#3e8ef7",
  "#8e6cf0",
  "#d6409f",
];

/** Couleur noire de repli pour les champs `<input type="color">`. */
export const COLOR_INPUT_FALLBACK = "#000000";

export interface PaletteOption {
  id: string;
  /** Aperçu : [fond, surface, ton 2, ton 3] en sombre puis en clair. */
  dark: [string, string, string, string];
  light: [string, string, string, string];
}

/** Familles de tons : la palette fixe la teinte, le thème choisit sombre/clair. */
export const PALETTES: PaletteOption[] = [
  { id: "graphite", dark: ["#0d0e10", "#191b1f", "#3e8ef7", "#8e6cf0"], light: ["#fbfbfa", "#ebebe8", "#3e8ef7", "#8e6cf0"] },
  { id: "minuit", dark: ["#0a0e17", "#151d2d", "#5b8cff", "#39c5e0"], light: ["#f7f9fd", "#e4eaf5", "#2f66e0", "#0e8fae"] },
  { id: "foret", dark: ["#0b100d", "#161f19", "#4cc38a", "#c7b25a"], light: ["#f8faf7", "#e5ece3", "#1f8a55", "#96760f"] },
  { id: "sable", dark: ["#12100d", "#201c17", "#e0a458", "#c46f4b"], light: ["#fbf8f2", "#ebe4d7", "#b9741c", "#a84b2a"] },
  { id: "prune", dark: ["#100c14", "#1d1625", "#a47cf3", "#e46fb0"], light: ["#fbf9fd", "#eae4f2", "#7349d6", "#c0347f"] },
  { id: "oled", dark: ["#000000", "#0f0f0f", "#8f8f8f", "#d4d4d4"], light: ["#ffffff", "#f2f2f2", "#555555", "#222222"] },
  { id: "brume", dark: ["#0c0f12", "#161a20", "#7aa2c8", "#93b8a8"], light: ["#f6f8fa", "#e7ecf1", "#3f6a99", "#3f7d6a"] },
  { id: "porcelaine", dark: ["#101214", "#1b1e22", "#d8b4a0", "#a6b8d4"], light: ["#fbfaf8", "#eeebe6", "#9c5a3c", "#4a6a99"] },
  { id: "ambre", dark: ["#120e08", "#1d1710", "#e9b949", "#e07a3f"], light: ["#fdf9f0", "#f2e9d6", "#a86a0a", "#b04f1c"] },
  { id: "ocean", dark: ["#07110f", "#0d1d1d", "#2ec4b6", "#3d8bfd"], light: ["#f4fbfa", "#e0f0ee", "#0f8c80", "#1f63c9"] },
  { id: "cerise", dark: ["#13090d", "#1f1118", "#f0657f", "#f0a35e"], light: ["#fdf6f7", "#f7e3e8", "#c22a4c", "#b3651a"] },
  { id: "aurore", dark: ["#0b0d16", "#131829", "#7f7df7", "#4fd1c5"], light: ["#f7f7fd", "#e8eaf7", "#5450d6", "#188f84"] },
];

export const DEFAULT_PALETTE = "graphite";

export function paletteId(id: string): string {
  return PALETTES.some((p) => p.id === id) ? id : DEFAULT_PALETTE;
}

// ---------- Palettes personnalisées (1 à 3 couleurs) ----------

/** Jetons CSS surchargés par une palette personnalisée (sombres ou clairs). */
export interface PaletteTokens {
  bg: string;
  surface: string;
  surface2: string;
  hover: string;
  border: string;
  borderStrong: string;
  fg: string;
  muted: string;
  faint: string;
  codeBg: string;
  tone2: string;
  tone3: string;
}

const TOKEN_VARS: Record<keyof PaletteTokens, string> = {
  bg: "--c-bg",
  surface: "--c-surface",
  surface2: "--c-surface-2",
  hover: "--c-hover",
  border: "--c-border",
  borderStrong: "--c-border-strong",
  fg: "--c-fg",
  muted: "--c-muted",
  faint: "--c-faint",
  codeBg: "--code-bg",
  tone2: "--tone-2",
  tone3: "--tone-3",
};

interface Hsl {
  h: number;
  s: number;
  l: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export function hexToHsl(hex: string): Hsl {
  const safe = isHexColor(hex) ? hex : "#f2622e";
  const r = parseInt(safe.slice(1, 3), 16) / 255;
  const g = parseInt(safe.slice(3, 5), 16) / 255;
  const b = parseInt(safe.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: s * 100, l: l * 100 };
}

export function hslToHex(h: number, s: number, l: number): string {
  const hh = ((h % 360) + 360) % 360;
  const ss = clamp(s, 0, 100) / 100;
  const ll = clamp(l, 0, 100) / 100;
  const c = (1 - Math.abs(2 * ll - 1)) * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = ll - c / 2;
  let rgb: [number, number, number];
  if (hh < 60) rgb = [c, x, 0];
  else if (hh < 120) rgb = [x, c, 0];
  else if (hh < 180) rgb = [0, c, x];
  else if (hh < 240) rgb = [0, x, c];
  else if (hh < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return `#${rgb
    .map((v) =>
      Math.round((v + m) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** Décale la teinte d'une couleur et ajuste la luminosité pour rester lisible. */
function shiftColor(hex: string, deg: number, mode: "dark" | "light"): string {
  const c = hexToHsl(hex);
  const l = mode === "dark" ? clamp(Math.max(c.l, 58), 0, 86) : clamp(Math.min(c.l, 42), 12, 100);
  const s = c.s < 8 ? 0 : clamp(c.s, 28, 88);
  return hslToHex(c.h + deg, s, l);
}

/** Ajuste un ton choisi par l'utilisateur pour qu'il ressorte sur le fond du thème. */
function readableTone(hex: string, mode: "dark" | "light"): string {
  if (!isHexColor(hex)) return mode === "dark" ? "#8f8f8f" : "#555555";
  const c = hexToHsl(hex);
  if (mode === "dark" && c.l < 50) return hslToHex(c.h, c.s, 60);
  if (mode === "light" && c.l > 52) return hslToHex(c.h, c.s, 40);
  return hex.toLowerCase();
}

/**
 * Décline 1 à 3 couleurs en jetons complets pour un thème donné :
 * la première couleur donne la teinte des fonds/surfaces et le ton primaire,
 * la deuxième le ton 2, la troisième le ton 3 (tons dérivés par rotation si absents).
 */
export function deriveCustomPalette(colors: readonly string[], mode: "dark" | "light"): PaletteTokens {
  const valid = colors.filter(isHexColor);
  const primary = valid[0] ?? "#f2622e";
  const p = hexToHsl(primary);
  const dark = mode === "dark";
  const neutral = (satFactor: number, maxSat: number, l: number): string =>
    hslToHex(p.h, clamp(p.s * satFactor, 0, maxSat), l);
  const tone2 = valid[1]
    ? readableTone(valid[1], mode)
    : shiftColor(primary, 42, mode);
  const tone3 = valid[2]
    ? readableTone(valid[2], mode)
    : valid[1]
      ? shiftColor(valid[1], -48, mode)
      : shiftColor(primary, -52, mode);
  return {
    bg: neutral(0.22, 14, dark ? 5 : 98.5),
    surface: neutral(0.26, 16, dark ? 8 : 95),
    surface2: neutral(0.28, 18, dark ? 11 : 92),
    hover: neutral(0.3, 20, dark ? 14 : 89),
    border: neutral(0.28, 18, dark ? 16.5 : 86),
    borderStrong: neutral(0.3, 20, dark ? 23 : 78),
    fg: neutral(0.12, 12, dark ? 92 : 12),
    muted: neutral(0.14, 14, dark ? 64 : 34),
    // Contrastes AA sur les surfaces dérivées (≥ 4,5:1).
    faint: neutral(0.12, 12, dark ? 55 : 40),
    codeBg: neutral(0.22, 14, dark ? 6 : 94),
    tone2,
    tone3,
  };
}

/** Palette personnalisée valide référencée par les réglages, sinon null. */
export function resolveCustomPalette(a: Pick<AppearanceSettings, "palette" | "customPalettes">): CustomPalette | null {
  const list = a.customPalettes ?? [];
  const found = list.find((p) => p.id === a.palette);
  if (!found) return null;
  const colors = found.colors.filter(isHexColor);
  if (colors.length < 1 || colors.length > 3) return null;
  return { ...found, colors };
}

/** Palette personnalisée valide, pour l'aperçu (fond, surface, ton 2, ton 3). */
export function customPalettePreview(p: CustomPalette, mode: "dark" | "light"): [string, string, string, string] {
  const t = deriveCustomPalette(p.colors, mode);
  return [t.bg, t.surface2, t.tone2, t.tone3];
}

/** Identifiant unique `custom-<slug>` (max 48 caractères). */
export function newCustomPaletteId(existing: readonly CustomPalette[]): string {
  for (let i = 0; i < 1000; i++) {
    const slug = Math.random().toString(36).slice(2, 7);
    const id = `custom-${slug}`;
    if (!existing.some((p) => p.id === id)) return id;
  }
  return `custom-${Date.now().toString(36)}`;
}

export const FONT_SIZE_MIN = 10;
export const FONT_SIZE_MAX = 24;

export function isHexColor(s: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(s);
}

/** Texte lisible (noir ou blanc) sur une couleur d'accent donnée (contraste WCAG). */
/** Luminance relative WCAG d'une couleur #rrggbb. */
export function luminance(hex: string): number {
  if (!isHexColor(hex)) return 0;
  const ch = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (ch[0] ?? 0) + 0.7152 * (ch[1] ?? 0) + 0.0722 * (ch[2] ?? 0);
}

/** Rapport de contraste WCAG entre deux couleurs #rrggbb (1 à 21). */
export function contrastRatio(a: string, b: string): number {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Mélange deux couleurs #rrggbb (`t` = part de `b`). */
export function mixHex(a: string, b: string, t: number): string {
  const mix = (i: number) => {
    const va = parseInt(a.slice(i, i + 2), 16);
    const vb = parseInt(b.slice(i, i + 2), 16);
    return Math.round(va + (vb - va) * t)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${mix(1)}${mix(3)}${mix(5)}`;
}

/**
 * Couleur de texte accentué respectant AA (≥ 5:1) sur la surface secondaire :
 * l'accent est conservé s'il est déjà lisible, sinon foncé (clair) ou éclairci
 * (sombre) par paliers.
 */
export function accessibleAccentText(accent: string, theme: "dark" | "light"): string {
  const safe = isHexColor(accent) ? accent.toLowerCase() : "#f2622e";
  // Surface la plus claire/sombre sur laquelle le texte accentué est posé.
  const bg = theme === "light" ? "#ebebe8" : "#191b1f";
  if (contrastRatio(safe, bg) >= 5) return safe;
  const target = theme === "light" ? "#000000" : "#ffffff";
  for (let t = 0.05; t <= 1.0001; t += 0.05) {
    const c = mixHex(safe, target, Math.min(1, t));
    if (contrastRatio(c, bg) >= 5) return c;
  }
  return target;
}

export function readableOn(hex: string): "#000000" | "#ffffff" {
  if (!isHexColor(hex)) return "#ffffff";
  const ch = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * (ch[0] ?? 0) + 0.7152 * (ch[1] ?? 0) + 0.0722 * (ch[2] ?? 0);
  // Contraste avec blanc vs noir.
  return (1.05 / (lum + 0.05)) >= ((lum + 0.05) / 0.05) ? "#ffffff" : "#000000";
}

function stackFor(list: FontOption[], name: string): string {
  const custom = customFontStack(name);
  if (custom) return custom;
  return (list.find((f) => f.name === name) ?? list[0]!).stack;
}

export function resolveTheme(theme: Theme, prefersDark: boolean): "dark" | "light" {
  if (theme === "system") return prefersDark ? "dark" : "light";
  return theme;
}

function prefersDark(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)").matches
    : true;
}

let transitionTimer: ReturnType<typeof setTimeout> | undefined;

/** Fond enchaîné des couleurs pendant ~300 ms (classe retirée ensuite). */
function themeTransition(root: HTMLElement): void {
  root.classList.add("cf-theme-transition");
  clearTimeout(transitionTimer);
  transitionTimer = setTimeout(() => root.classList.remove("cf-theme-transition"), 320);
}

export function applyAppearance(a: AppearanceSettings, root: HTMLElement = document.documentElement): void {
  const accent = isHexColor(a.accent) ? a.accent : "#f2622e";
  const theme = resolveTheme(a.theme, prefersDark());
  const custom = resolveCustomPalette(a);
  const palette = custom ? custom.id : paletteId(a.palette);
  const motion = a.animations === false ? "off" : "on";
  const before = root.dataset.theme ? `${root.dataset.theme}|${root.dataset.palette}|${root.style.getPropertyValue("--accent")}` : null;
  if (before !== null && motion === "on" && before !== `${theme}|${palette}|${accent}`) themeTransition(root);
  root.dataset.theme = theme;
  root.dataset.palette = palette;
  if (custom) {
    const tokens = deriveCustomPalette(custom.colors, theme);
    for (const key of Object.keys(TOKEN_VARS) as (keyof PaletteTokens)[]) {
      root.style.setProperty(TOKEN_VARS[key], tokens[key]);
    }
  } else {
    for (const prop of Object.values(TOKEN_VARS)) root.style.removeProperty(prop);
  }
  root.dataset.motion = motion;
  root.dataset.density = a.density;
  root.style.setProperty("--accent", accent);
  root.style.setProperty("--accent-fg", readableOn(accent));
  root.style.setProperty("--accent-text", accessibleAccentText(accent, theme));
  root.style.setProperty("--font-ui-stack", stackFor(UI_FONTS, a.fontUi));
  root.style.setProperty("--font-mono-stack", stackFor(MONO_FONTS, a.fontMono));
  const size = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(a.fontSize)));
  root.style.setProperty("--font-size", `${size}px`);
}

/** Réapplique le thème quand la préférence système change (mode « système »). */
export function watchSystemTheme(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}
