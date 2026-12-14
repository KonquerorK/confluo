/**
 * Application en direct des réglages d'apparence (variables CSS + attributs
 * `data-theme` / `data-density` sur <html>). Polices 100 % locales (@fontsource).
 */
import type { AppearanceSettings, Theme } from "./contract";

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
];

export const DEFAULT_PALETTE = "graphite";

export function paletteId(id: string): string {
  return PALETTES.some((p) => p.id === id) ? id : DEFAULT_PALETTE;
}

export const FONT_SIZE_MIN = 10;
export const FONT_SIZE_MAX = 24;

export function isHexColor(s: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(s);
}

/** Texte lisible (noir ou blanc) sur une couleur d'accent donnée (contraste WCAG). */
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
  const palette = paletteId(a.palette);
  const motion = a.animations === false ? "off" : "on";
  const before = root.dataset.theme ? `${root.dataset.theme}|${root.dataset.palette}|${root.style.getPropertyValue("--accent")}` : null;
  if (before !== null && motion === "on" && before !== `${theme}|${palette}|${accent}`) themeTransition(root);
  root.dataset.theme = theme;
  root.dataset.palette = palette;
  root.dataset.motion = motion;
  root.dataset.density = a.density;
  root.style.setProperty("--accent", accent);
  root.style.setProperty("--accent-fg", readableOn(accent));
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
