import { describe, expect, it } from "vitest";
import type { AppearanceSettings, CustomPalette } from "./contract";
import {
  applyAppearance,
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
