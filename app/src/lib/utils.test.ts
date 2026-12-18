import { describe, expect, it } from "vitest";
import { cleanWindowsPath } from "./utils";

describe("cleanWindowsPath", () => {
  it("retire le préfixe verbatim des lecteurs Windows", () => {
    expect(cleanWindowsPath(String.raw`\\?\C:\projets\application`)).toBe(String.raw`C:\projets\application`);
  });

  it("convertit les chemins UNC verbatim", () => {
    expect(cleanWindowsPath(String.raw`\\?\UNC\serveur\partage\modèle.gguf`)).toBe(
      String.raw`\\serveur\partage\modèle.gguf`,
    );
  });

  it("laisse inchangés les chemins déjà propres", () => {
    expect(cleanWindowsPath(String.raw`C:\projets\application`)).toBe(String.raw`C:\projets\application`);
    expect(cleanWindowsPath("/home/utilisateur/projet")).toBe("/home/utilisateur/projet");
    expect(cleanWindowsPath("")).toBe("");
  });
});
