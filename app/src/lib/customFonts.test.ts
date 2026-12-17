import { beforeEach, describe, expect, it } from "vitest";
import { applyAppearance } from "./appearance";
import { DEFAULT_SETTINGS } from "./mock";
import {
  CUSTOM_FONT_PREFIX,
  customFontStack,
  loadCustomFonts,
  makeCustomFont,
  registerCustomFonts,
  resetCustomFontsCache,
  saveCustomFonts,
} from "./customFonts";

describe("customFonts", () => {
  beforeEach(() => {
    localStorage.clear();
    resetCustomFontsCache();
  });

  it("enregistre et recharge une police personnalisée", () => {
    expect(loadCustomFonts()).toEqual([]);
    const font = makeCustomFont("Ma Police", "", 2048);
    expect(font.name).toBe("Ma Police");
    expect(font.family).toContain("Confluo Custom");
    saveCustomFonts([font]);
    resetCustomFontsCache();
    expect(loadCustomFonts()).toEqual([font]);
    expect(customFontStack(`${CUSTOM_FONT_PREFIX}${font.id}`)).toContain(font.family);
    expect(customFontStack("Inter")).toBeNull();
    expect(customFontStack(`${CUSTOM_FONT_PREFIX}inconnue`)).toBeNull();
  });

  it("applique la pile de la police personnalisée à l'interface", () => {
    const font = makeCustomFont("Lecture", "", 1024);
    saveCustomFonts([font]);
    const root = document.createElement("html");
    applyAppearance(
      { ...DEFAULT_SETTINGS.appearance, fontUi: `${CUSTOM_FONT_PREFIX}${font.id}` },
      root,
    );
    expect(root.style.getPropertyValue("--font-ui-stack")).toContain(font.family);
  });

  it("ignore l'enregistrement quand la FontFace API est absente", async () => {
    await expect(registerCustomFonts([])).resolves.toBeUndefined();
  });
});
