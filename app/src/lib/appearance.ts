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

export function applyAppearance(a: AppearanceSettings, root: HTMLElement = document.documentElement): void {
  const accent = isHexColor(a.accent) ? a.accent : "#f2622e";
  root.dataset.theme = resolveTheme(a.theme, prefersDark());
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
