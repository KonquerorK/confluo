import { describe, expect, it } from "vitest";
import { codeFilename, extensionFor, hasOpenFence, mimeFor, sanitizeName } from "./files";

describe("codeFilename", () => {
  it("lit la méta du bloc", () => {
    expect(codeFilename("ts", 'title="src/somme.ts"', "")).toBe("somme.ts");
    expect(codeFilename("py", "main.py", "")).toBe("main.py");
    expect(codeFilename("rust", "filename=lib.rs", "")).toBe("lib.rs");
  });
  it("lit un commentaire de première ligne", () => {
    expect(codeFilename("python", null, "# file: outils/app.py\nprint(1)")).toBe("app.py");
    expect(codeFilename("js", null, "// fichier: index.js\n")).toBe("index.js");
  });
  it("retombe sur l'extension du langage", () => {
    expect(codeFilename("typescript", null, "const a = 1;", "reponse-2")).toBe("reponse-2.ts");
    expect(codeFilename(null, null, "x")).toBe("code.txt");
    expect(codeFilename("dockerfile", null, "FROM x")).toBe("Dockerfile");
  });
  it("assainit les noms", () => {
    expect(sanitizeName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeName("mon fichier?.txt")).toBe("mon_fichier_.txt");
    expect(extensionFor("PowerShell")).toBe("ps1");
    expect(mimeFor("a.json")).toBe("application/json;charset=utf-8");
  });
});

describe("hasOpenFence", () => {
  it("détecte un bloc en cours d'écriture", () => {
    expect(hasOpenFence("Voici :\n```ts\nconst a = 1;")).toBe(true);
    expect(hasOpenFence("```ts\nconst a = 1;\n```\nfin")).toBe(false);
    expect(hasOpenFence("````md\n```\ninterne\n```\n")).toBe(true);
    expect(hasOpenFence("texte simple")).toBe(false);
  });
});
