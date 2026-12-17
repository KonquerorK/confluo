import { describe, expect, it } from "vitest";
import { catalogFor, mergeModels } from "@/components/settings/ManualModels";
import {
  countLines,
  entriesFromFiles,
  fileBlockText,
  LIMITS,
  looksBinary,
  parseFileBlock,
  readEntries,
  splitUserContent,
} from "./attachments";

const file = (name: string, body: string | Uint8Array<ArrayBuffer>, type = "text/plain") => new File([body], name, { type });

describe("blocs fichier", () => {
  it("aller-retour fileBlockText / parseFileBlock", () => {
    const raw = fileBlockText('dir/a "b".rs', "fn main() {}\nlet x = 1;\n");
    expect(raw.startsWith('<file path="dir/a &quot;b&quot;.rs" lines="2">\n')).toBe(true);
    expect(parseFileBlock(raw)).toEqual({ path: 'dir/a "b".rs', lines: 2, text: "fn main() {}\nlet x = 1;" });
    expect(parseFileBlock("texte normal")).toBeNull();
  });

  it("compte les lignes", () => {
    expect(countLines("")).toBe(0);
    expect(countLines("a")).toBe(1);
    expect(countLines("a\nb\n")).toBe(2);
  });

  it("sépare texte saisi et pièces jointes", () => {
    const parts = splitUserContent([
      { type: "text", text: fileBlockText("a.txt", "x") },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AA" } },
      { type: "text", text: "Explique" },
    ]);
    expect(parts.text).toBe("Explique");
    expect(parts.attachments).toHaveLength(2);
  });
});

describe("lecture", () => {
  it("détecte le binaire", () => {
    expect(looksBinary(new Uint8Array([72, 0, 73]))).toBe(true);
    expect(looksBinary(new TextEncoder().encode("bonjour\n"))).toBe(false);
  });

  it("lit texte et image, ignore binaire, trop gros et doublons", async () => {
    const big = "x".repeat(LIMITS.fileBytes + 1);
    const r = await readEntries(
      [
        { file: file("a.ts", "const a = 1;\r\n"), path: "src/a.ts" },
        { file: file("p.png", new Uint8Array([137, 80, 78, 71]), "image/png"), path: "p.png" },
        { file: file("b.bin", new Uint8Array([1, 0, 2])), path: "b.bin" },
        { file: file("big.txt", big), path: "big.txt" },
        { file: file("a.ts", "dup"), path: "src/a.ts" },
      ],
      [],
    );
    expect(r.attachments.map((a) => [a.path, a.kind])).toEqual([
      ["src/a.ts", "file"],
      ["p.png", "image"],
    ]);
    expect(r.attachments[0]!.block).toEqual({ type: "text", text: fileBlockText("src/a.ts", "const a = 1;\n") });
    expect(r.skipped).toEqual([
      { path: "b.bin", reason: "binary" },
      { path: "big.txt", reason: "tooLarge" },
    ]);
  });

  it("ignore node_modules et .git dans un dossier choisi", () => {
    const mk = (rel: string) => {
      const f = file(rel.split("/").pop()!, "x");
      Object.defineProperty(f, "webkitRelativePath", { value: rel });
      return f;
    };
    const e = entriesFromFiles([mk("app/src/a.ts"), mk("app/node_modules/x/i.js"), mk("app/.git/HEAD")]);
    expect(e.map((x) => x.path)).toEqual(["app/src/a.ts"]);
  });
});

describe("modèles manuels", () => {
  it("fusionne sans doublon et met à jour le nom", () => {
    expect(mergeModels([{ id: "a" }, { id: "b" }], [{ id: "b", displayName: "B" }, { id: "c" }])).toEqual([
      { id: "a" },
      { id: "b", displayName: "B" },
      { id: "c" },
    ]);
  });

  it("propose le catalogue free-pi selon l'URL", () => {
    expect(catalogFor("https://inference.freepi.ai/v1")).toBe("free-pi");
    expect(catalogFor("https://api.openai.com/v1")).toBeNull();
    expect(catalogFor("https://notfreepi.ai.evil.com")).toBeNull();
    expect(catalogFor(null)).toBeNull();
  });
});
