import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { AppearanceSettings, CustomPalette } from "./contract";
import {
  ACCENTS,
  accessibleAccentText,
  applyAppearance,
  contrastRatio,
  customPalettePreview,
  deriveCustomPalette,
  isHexColor,
  newCustomPaletteId,
  resolveCustomPalette,
} from "./appearance";

const custom: CustomPalette = {
  id: "custom-test-1",
  name: "Océan",
  colors: ["#0ea5e9", "#22d3ee", "#a78bfa"],
};

function settings(patch: Partial<AppearanceSettings> = {}): AppearanceSettings {
  return {
    theme: "dark",
    accent: "#f2622e",
    fontUi: "Inter",
    fontMono: "JetBrains Mono",
    fontSize: 14,
    density: "compact",
    palette: "graphite",
    customPalettes: [],
    animations: false,
    ...patch,
  };
}

describe("palettes personnalisées", () => {
  it("décline 3 couleurs en jetons valides et lisibles", () => {
    for (const mode of ["dark", "light"] as const) {
      const t = deriveCustomPalette(custom.colors, mode);
      expect(Object.values(t).every(isHexColor)).toBe(true);
    }
    const dark = deriveCustomPalette(custom.colors, "dark");
    const light = deriveCustomPalette(custom.colors, "light");
    // En sombre, les tons choisis sont conservés tels quels.
    expect(dark.tone2).toBe("#22d3ee");
    expect(dark.tone3).toBe("#a78bfa");
    // En clair, un ton trop lumineux est assombri pour rester lisible.
    expect(light.tone2).not.toBe("#22d3ee");
    expect(isHexColor(light.tone2)).toBe(true);
    expect(dark.bg).not.toBe(light.bg);
  });

  it("dérive les tons manquants à partir d'une seule couleur", () => {
    const t = deriveCustomPalette(["#e5484d"], "dark");
    expect(isHexColor(t.tone2)).toBe(true);
    expect(isHexColor(t.tone3)).toBe(true);
    expect(t.tone2).not.toBe(t.tone3);
    expect(t.bg).not.toBe("#000000");
  });

  it("ajuste un ton trop sombre en thème sombre", () => {
    const t = deriveCustomPalette(["#3e8ef7", "#101010"], "dark");
    expect(t.tone2).not.toBe("#101010");
    expect(isHexColor(t.tone2)).toBe(true);
  });

  it("résout une palette personnalisée valide et ignore les invalides", () => {
    expect(resolveCustomPalette({ palette: custom.id, customPalettes: [custom] })?.id).toBe(custom.id);
    expect(resolveCustomPalette({ palette: "graphite", customPalettes: [custom] })).toBeNull();
    expect(
      resolveCustomPalette({
        palette: custom.id,
        customPalettes: [{ ...custom, colors: ["#bad", "#fff", "#fff", "#fff"] }],
      }),
    ).toBeNull();
    expect(resolveCustomPalette({ palette: custom.id, customPalettes: [] })).toBeNull();
  });

  it("génère des identifiants uniques au format attendu", () => {
    const id = newCustomPaletteId([custom]);
    expect(id).toMatch(/^custom-[a-z0-9]+$/);
    expect(id).not.toBe(custom.id);
    expect(id.length).toBeLessThanOrEqual(48);
  });

  it("fournit un aperçu [fond, surface, ton 2, ton 3]", () => {
    const p = customPalettePreview(custom, "dark");
    expect(p).toHaveLength(4);
    expect(p.every(isHexColor)).toBe(true);
  });
});

describe("contrastes AA", () => {
  it("garde tous les jetons de texte lisibles dans les 12 palettes (sombre et clair)", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/globals.css"), "utf8");
    const re = /\[data-theme="(dark|light)"\](?:\[data-palette="([a-z]+)"\])?\s*\{([^}]*)\}/g;
    const base: Record<string, Record<string, string>> = { dark: {}, light: {} };
    const palettes: Record<string, Record<string, string>> = {};
    for (const m of css.matchAll(re)) {
      const theme = m[1]!;
      const name = m[2];
      const block: Record<string, string> = {};
      for (const decl of m[3]!.matchAll(/--(c-[a-z0-9-]+|hl-[a-z]+):\s*(#[0-9a-fA-F]{6})/g)) {
        block[decl[1]!] = decl[2]!;
      }
      if (name) palettes[`${theme}:${name}`] = { ...base[theme], ...block };
      else Object.assign(base[theme]!, block);
    }
    const problems: string[] = [];
    const check = (label: string, fg: string | undefined, bg: string, min: number) => {
      if (!fg || !isHexColor(fg)) return;
      const ratio = contrastRatio(fg, bg);
      if (ratio < min) problems.push(`${label} ${fg} sur ${bg} = ${ratio.toFixed(2)} < ${min}`);
    };
    const hlTokens = ["hl-keyword", "hl-string", "hl-number", "hl-comment", "hl-title", "hl-attr", "hl-type"];
    for (const [key, t] of Object.entries(palettes)) {
      const theme = key.split(":")[0]!;
      const codeBg = t["code-bg"];
      if (codeBg) {
        for (const token of hlTokens) {
          check(`${key} ${token} sur code-bg`, base[theme]![token], codeBg, 4.5);
        }
      }
      const mix = (fg: string, t2: string, f: number) => {
        const ch = (i: number) =>
          Math.round(
            parseInt(fg.slice(i, i + 2), 16) * f + parseInt(t2.slice(i, i + 2), 16) * (1 - f),
          )
            .toString(16)
            .padStart(2, "0");
        return `#${ch(1)}${ch(3)}${ch(5)}`;
      };
      for (const surface of ["c-surface", "c-surface-2"]) {
        const bg = t[surface];
        if (!bg) continue;
        for (const token of ["c-fg", "c-muted", "c-faint", "c-ok", "c-warn", "c-danger"]) {
          check(`${key} ${token}`, t[token], bg, token === "c-fg" ? 7 : 4.5);
        }
        for (const token of ["c-ok", "c-warn", "c-danger"]) {
          const tinted = mix(t[token]!, bg, 0.1);
          check(`${key} ${token} sur fond 10%`, t[token], tinted, 4.5);
        }
      }
      const bg = t["c-bg"];
      if (bg) {
        for (const token of ["c-fg", "c-muted", "c-faint", "c-ok", "c-warn", "c-danger"]) {
          check(`${key} ${token} sur fond`, t[token], bg, token === "c-fg" ? 7 : 4.5);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("rend le texte accentué lisible sur les deux thèmes", () => {
    for (const accent of ACCENTS) {
      expect(contrastRatio(accessibleAccentText(accent, "light"), "#ebebe8")).toBeGreaterThanOrEqual(5);
      expect(contrastRatio(accessibleAccentText(accent, "dark"), "#191b1f")).toBeGreaterThanOrEqual(5);
    }
  });

  it("garde les textes secondaires lisibles dans les palettes dérivées", () => {
    for (const colors of [["#0ea5e9"], ["#e5484d", "#22d3ee"], ["#111111", "#f5f5f5", "#7c3aed"]]) {
      const dark = deriveCustomPalette(colors, "dark");
      expect(contrastRatio(dark.faint, dark.surface2)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark.muted, dark.surface2)).toBeGreaterThanOrEqual(4.5);
      const light = deriveCustomPalette(colors, "light");
      expect(contrastRatio(light.faint, light.surface2)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light.muted, light.surface2)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("publie --accent-text selon le thème", () => {
    const root = document.documentElement;
    applyAppearance(settings({ theme: "light", accent: "#f2622e" }), root);
    const lightText = root.style.getPropertyValue("--accent-text");
    expect(contrastRatio(lightText, "#ebebe8")).toBeGreaterThanOrEqual(5);
    applyAppearance(settings({ theme: "dark", accent: "#f2622e" }), root);
    expect(root.style.getPropertyValue("--accent-text")).toBe("#f2622e");
  });
});

describe("applyAppearance avec palette personnalisée", () => {
  it("applique les jetons en ligne puis les retire pour une palette prédéfinie", () => {
    const root = document.documentElement;
    applyAppearance(settings({ palette: custom.id, customPalettes: [custom] }), root);
    expect(root.dataset.palette).toBe(custom.id);
    expect(root.style.getPropertyValue("--c-bg")).toMatch(/^#[0-9a-f]{6}$/);
    expect(root.style.getPropertyValue("--tone-2")).toBe("#22d3ee");

    applyAppearance(settings({ palette: "minuit" }), root);
    expect(root.dataset.palette).toBe("minuit");
    expect(root.style.getPropertyValue("--c-bg")).toBe("");
    expect(root.style.getPropertyValue("--tone-2")).toBe("");
  });

  it("retombe sur graphite si la palette personnalisée n'existe plus", () => {
    const root = document.documentElement;
    applyAppearance(settings({ palette: "custom-disparue", customPalettes: [] }), root);
    expect(root.dataset.palette).toBe("graphite");
    expect(root.style.getPropertyValue("--c-bg")).toBe("");
  });
});
