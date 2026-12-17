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

const file = (name: string, body: string | Uint8Array, type = "text/plain") =>
  new File([body as BlobPart], name, { type });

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

describe("documents bureautiques", () => {
  // ZIP « store » minimal (méthode 0) pour fabriquer un docx de test.
  function storedZip(files: Record<string, string>): Uint8Array {
    const enc = new TextEncoder();
    const parts: Uint8Array[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
      const nameB = enc.encode(name);
      const data = enc.encode(content);
      const local = new Uint8Array(30 + nameB.length + data.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(8, 0, true); // méthode store
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameB.length, true);
      local.set(nameB, 30);
      local.set(data, 30 + nameB.length);
      parts.push(local);
      const cd = new Uint8Array(46 + nameB.length);
      const cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(10, 0, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameB.length, true);
      cv.setUint32(42, offset, true);
      cd.set(nameB, 46);
      central.push(cd);
      offset += local.length;
    }
    const cdSize = central.reduce((n, c) => n + c.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, central.length, true);
    ev.setUint16(10, central.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    const total = offset + cdSize + 22;
    const out = new Uint8Array(total);
    let p = 0;
    for (const x of parts) {
      out.set(x, p);
      p += x.length;
    }
    for (const x of central) {
      out.set(x, p);
      p += x.length;
    }
    out.set(eocd, p);
    return out;
  }

  it("lit un classeur xlsx et un classeur xls", async () => {
    const XLSX = await import("xlsx");
    for (const bookType of ["xlsx", "biff8"] as const) {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Produit", "Prix"], ["Pomme", 1.5]]), "Ventes");
      const data = XLSX.write(wb, { type: "array", bookType }) as ArrayBuffer;
      const name = bookType === "biff8" ? "ventes.xls" : "ventes.xlsx";
      const r = await readEntries([{ file: file(name, new Uint8Array(data)), path: name }], []);
      expect(r.skipped).toEqual([]);
      expect(r.attachments).toHaveLength(1);
      const block = r.attachments[0]!.block;
      const text = block.type === "text" ? block.text : "";
      expect(text).toContain("## Feuille : Ventes");
      expect(text).toContain("Pomme");
      expect(text).toContain("1.5");
    }
  });

  it("lit un CSV encodé en Windows-1252", async () => {
    // « Prénom;Âge\nÉlise;30 » en Windows-1252 (é = 0xE9, É = 0xC9, Â = 0xC2).
    const bytes = new Uint8Array([
      0x50, 0x72, 0xe9, 0x6e, 0x6f, 0x6d, 0x3b, 0xc2, 0x67, 0x65, 0x0a, 0xc9, 0x6c, 0x69, 0x73, 0x65, 0x3b, 0x33, 0x30,
    ]);
    const r = await readEntries([{ file: file("contacts.csv", bytes, "text/csv"), path: "contacts.csv" }], []);
    const block = r.attachments[0]!.block;
    expect(block.type === "text" ? block.text : "").toContain("Prénom;Âge\nÉlise;30");
  });

  it("lit un document Word docx", async () => {
    const doc = storedZip({
      "word/document.xml":
        '<w:document><w:body><w:p><w:r><w:t>Bonjour</w:t></w:r><w:r><w:t xml:space="preserve"> le monde</w:t></w:r></w:p><w:p><w:r><w:t>Deuxième &amp; paragraphe</w:t></w:r></w:p></w:body></w:document>',
    });
    const r = await readEntries([{ file: file("lettre.docx", doc), path: "lettre.docx" }], []);
    const block = r.attachments[0]!.block;
    const text = block.type === "text" ? block.text : "";
    expect(text).toContain("Bonjour le monde\nDeuxième & paragraphe");
  });

  it("lit un PDF texte simple", async () => {
    const pdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj
4 0 obj << /Length 44 >>
stream
BT /F1 12 Tf 72 720 Td (Bonjour PDF) Tj ET
endstream
endobj
%%EOF
`;
    const r = await readEntries([{ file: file("note.pdf", new TextEncoder().encode(pdf)), path: "note.pdf" }], []);
    const block = r.attachments[0]!.block;
    expect(block.type === "text" ? block.text : "").toContain("Bonjour PDF");
  });

  it("nomme les fichiers ignorés et donne la raison", async () => {
    const r = await readEntries(
      [
        { file: file("archive.docx", new TextEncoder().encode("pas un zip")), path: "archive.docx" },
        { file: file("data.bin", new Uint8Array([1, 0, 2])), path: "data.bin" },
      ],
      [],
    );
    expect(r.attachments).toEqual([]);
    expect(r.skipped).toEqual([
      { path: "archive.docx", reason: "unsupported" },
      { path: "data.bin", reason: "binary" },
    ]);
  });
});
