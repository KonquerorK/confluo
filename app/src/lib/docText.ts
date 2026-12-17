/**
 * Extraction de texte des documents joints, côté webview (aucun envoi réseau) :
 * - classeurs Excel/ODS (xlsx, xls, xlsm, ods) via SheetJS chargé à la demande ;
 * - documents Word (docx) : lecture du ZIP (DecompressionStream) et du XML ;
 * - PDF : décompression FlateDecode et lecture des opérateurs de texte ;
 * - texte : détection d'encodage (UTF-8, UTF-16, Windows-1252).
 */

/** Texte décodé avec détection d'encodage (BOM, UTF-8 strict puis Windows-1252). */
export function textFromBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  const body = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    // Windows-1252 : accents des fichiers CSV/texte produits par Excel.
    return new TextDecoder("windows-1252").decode(body);
  }
}

async function inflate(data: Uint8Array, format: "deflate" | "deflate-raw"): Promise<Uint8Array> {
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  void writer.write(data as unknown as BufferSource);
  void writer.close();
  const chunks: Uint8Array[] = [];
  const reader = ds.readable.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value as Uint8Array);
  }
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

// ---------- ZIP minimal (docx / odt) ----------

function u16(b: Uint8Array, o: number): number {
  return b[o]! | (b[o + 1]! << 8);
}
function u32(b: Uint8Array, o: number): number {
  return (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;
}

/** Extrait les fichiers d'une archive ZIP (méthodes store et deflate). */
export async function unzip(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  // Recherche de l'End Of Central Directory depuis la fin.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (u32(bytes, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("archive ZIP illisible");
  const count = u16(bytes, eocd + 10);
  let p = u32(bytes, eocd + 16);
  const dec = new TextDecoder("utf-8");
  for (let i = 0; i < count && p + 46 <= bytes.length; i++) {
    if (u32(bytes, p) !== 0x02014b50) break;
    const method = u16(bytes, p + 10);
    const compSize = u32(bytes, p + 20);
    const nameLen = u16(bytes, p + 28);
    const extraLen = u16(bytes, p + 30);
    const commentLen = u16(bytes, p + 32);
    const localOffset = u32(bytes, p + 42);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (localOffset + 30 > bytes.length || u32(bytes, localOffset) !== 0x04034b50) continue;
    const lName = u16(bytes, localOffset + 26);
    const lExtra = u16(bytes, localOffset + 28);
    const start = localOffset + 30 + lName + lExtra;
    const raw = bytes.subarray(start, start + compSize);
    if (name.endsWith("/")) continue;
    try {
      if (method === 0) out.set(name, raw);
      else if (method === 8) out.set(name, await inflate(raw, "deflate-raw"));
    } catch {
      /* entrée illisible : ignorée */
    }
  }
  return out;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Transforme `word/document.xml` (docx) en texte brut lisible. */
export function docxXmlToText(xml: string): string {
  const body = xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br\/>/g, "\n")
    .replace(/<w:cr\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<\/w:tc>/g, "\t")
    .replace(/<\/w:tr>/g, "\n");
  const text = body.replace(/<[^>]+>/g, "");
  return decodeXmlEntities(text)
    .split("\n")
    .map((l) => l.replace(/\t+$/, "").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function extractDocx(bytes: Uint8Array): Promise<string> {
  const files = await unzip(bytes);
  const doc = files.get("word/document.xml");
  if (!doc) throw new Error("document Word sans contenu texte (word/document.xml absent)");
  const text = docxXmlToText(new TextDecoder("utf-8").decode(doc));
  if (!text.trim()) throw new Error("document Word vide");
  return text;
}

// ---------- Tableurs (xlsx, xls, ods) ----------

/** Feuilles d'un classeur, en texte tabulé (une section par feuille). */
export async function extractSpreadsheet(bytes: Uint8Array, filename: string): Promise<string> {
  const XLSX = await import("xlsx");
  const wb = XLSX.read(bytes, { type: "array", raw: false, cellDates: true });
  const parts: string[] = [];
  for (const name of wb.SheetNames) {
    const sheet = wb.Sheets[name];
    if (!sheet) continue;
    const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false, FS: "\t" }).trimEnd();
    if (csv.trim()) parts.push(`## Feuille : ${name}\n${csv}`);
  }
  if (!parts.length) throw new Error(`classeur ${filename} vide`);
  return parts.join("\n\n");
}

// ---------- PDF ----------

function decodePdfString(raw: string): string {
  // Chaîne littérale PDF : échappements et suites octales.
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = raw[++i];
    if (n === undefined) break;
    if (n === "n") out += "\n";
    else if (n === "r") out += "\r";
    else if (n === "t") out += "\t";
    else if (n === "b") out += "\b";
    else if (n === "f") out += "\f";
    else if (n === "\r") {
      if (raw[i + 1] === "\n") i++;
    } else if (n === "\n") {
      /* continuation */
    } else if (n >= "0" && n <= "7") {
      let oct = n;
      for (;;) {
        const next = raw[i + 1];
        if (oct.length >= 3 || next === undefined || next < "0" || next > "7") break;
        oct += next;
        i++;
      }
      out += String.fromCharCode(parseInt(oct, 8));
    } else out += n;
  }
  return out;
}

function decodePdfHex(hex: string): string {
  const clean = hex.replace(/[^0-9a-fA-F]/g, "");
  const padded = clean.length % 2 ? `${clean}0` : clean;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  return new TextDecoder("latin1").decode(bytes);
}

/** Extrait le texte des opérateurs Tj / TJ / ' / " d'un flux de contenu PDF. */
export function pdfContentText(stream: string): string {
  let out = "";
  // Parcourt les chaînes et les opérateurs ; ignore le reste.
  const re = /\((?:\\.|[^\\()])*\)|<[0-9a-fA-F\s]+>|\[|\]|T[jJ*dD]|ET|'|"/g;
  let inArray = false;
  const stack: string[] = [];
  for (const m of stream.matchAll(re)) {
    const tok = m[0];
    if (tok === "[") {
      inArray = true;
      stack.length = 0;
      continue;
    }
    if (tok === "]") {
      inArray = false;
      continue;
    }
    const isString = tok.startsWith("(") || tok.startsWith("<");
    if (isString) {
      const text = tok.startsWith("(") ? decodePdfString(tok.slice(1, -1)) : decodePdfHex(tok.slice(1, -1));
      if (inArray) stack.push(text);
      else out += text;
      continue;
    }
    if (inArray) {
      if (tok === "TJ") {
        out += stack.join("");
        stack.length = 0;
        inArray = false;
      }
      continue;
    }
    if (tok === "Tj") continue;
    if (tok === "'" || tok === '"' || tok === "T*" || tok === "Td" || tok === "TD" || tok === "ET") {
      out += "\n";
    }
  }
  return out;
}

function looksLikeText(out: string): boolean {
  if (!out.trim()) return false;
  let good = 0;
  let total = 0;
  for (const ch of out) {
    if (ch === "\n" || ch === " " || ch === "\t") continue;
    total++;
    const c = ch.codePointAt(0) ?? 0;
    if (c >= 32 && c <= 0x2122) good++;
  }
  return total > 0 && good / total > 0.75;
}

export async function extractPdf(bytes: Uint8Array): Promise<string> {
  const latin = new TextDecoder("latin1").decode(bytes);
  if (/\/Encrypt\s/.test(latin)) throw new Error("PDF protégé par mot de passe");
  const chunks: string[] = [];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(latin))) {
    const start = m.index + m[0].length;
    const end = latin.indexOf("endstream", start);
    if (end < 0) break;
    const dictStart = latin.lastIndexOf("obj", m.index);
    const dict = latin.slice(Math.max(0, dictStart), m.index);
    const raw = bytes.subarray(start, end);
    let data: Uint8Array | null = null;
    if (/FlateDecode/.test(dict)) {
      try {
        data = await inflate(raw, "deflate");
      } catch {
        try {
          data = await inflate(raw, "deflate-raw");
        } catch {
          data = null;
        }
      }
    } else if (!/\/Filter/.test(dict)) {
      data = raw;
    }
    if (!data) continue;
    const content = new TextDecoder("latin1").decode(data);
    if (!/\bT[jJ]\b|\bTJ\b/.test(content)) continue;
    const text = pdfContentText(content);
    if (looksLikeText(text)) chunks.push(text);
    re.lastIndex = end;
  }
  const text = chunks
    .join("\n\n")
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter((l, i, arr) => l.length > 0 || (i > 0 && arr[i - 1]!.length > 0))
    .join("\n")
    .trim();
  if (!text) throw new Error("PDF sans texte extractible (document scanné ou protégé)");
  return text;
}

export type DocumentKind = "spreadsheet" | "docx" | "pdf";

export function documentKind(filename: string): DocumentKind | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (["xlsx", "xls", "xlsm", "xlsb", "ods"].includes(ext)) return "spreadsheet";
  if (ext === "docx") return "docx";
  if (ext === "pdf") return "pdf";
  return null;
}

/** Extrait le texte d'un document pris en charge (lève une Error explicite sinon). */
export async function extractDocument(bytes: Uint8Array, filename: string): Promise<string> {
  const kind = documentKind(filename);
  if (kind === "spreadsheet") return extractSpreadsheet(bytes, filename);
  if (kind === "docx") return extractDocx(bytes);
  if (kind === "pdf") return extractPdf(bytes);
  throw new Error("format non pris en charge");
}
