/**
 * Pièces jointes du composer : fichiers et dossiers glissés-déposés, collés
 * ou choisis. Les fichiers texte deviennent un bloc `<file path="…">` (lu par
 * tous les modèles), les images un bloc image base64. Comme Claude Code, le
 * contenu est affiché ensuite sous forme de carte « Lu » repliable.
 */
import type { ContentBlock } from "./contract";
import { documentKind, extractDocument, textFromBytes } from "./docText";

export const LIMITS = {
  /** Fichier texte individuel. */
  fileBytes: 512 * 1024,
  /** Document bureautique (xlsx, xls, docx, pdf…). */
  docBytes: 12 * 1024 * 1024,
  /** Image individuelle (avant base64). */
  imageBytes: 5 * 1024 * 1024,
  /** Total d'un message (≈ limite backend de 20 Mo en base64). */
  totalBytes: 14 * 1024 * 1024,
  files: 200,
} as const;

/** Dossiers ignorés lors du parcours d'un dossier déposé. */
const SKIP_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "target",
  "dist",
  "build",
  ".next",
  ".venv",
  "venv",
  "__pycache__",
  ".idea",
  ".vs",
  ".cache",
]);

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export type SkipReason = "binary" | "tooLarge" | "limit" | "unsupported";

export interface Attachment {
  id: string;
  /** Chemin relatif (dossier déposé) ou nom du fichier. */
  path: string;
  kind: "file" | "image";
  size: number;
  /** Nombre de lignes (fichiers texte). */
  lines?: number;
  block: ContentBlock;
  /** Aperçu (data URL) pour les images. */
  preview?: string;
}

export interface ReadResult {
  attachments: Attachment[];
  skipped: { path: string; reason: SkipReason }[];
}

/** Échappe les guillemets d'un attribut XML. */
function attr(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

function unattr(v: string): string {
  return v.replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

export function countLines(text: string): number {
  if (!text) return 0;
  const n = text.split("\n").length;
  return text.endsWith("\n") ? n - 1 : n;
}

/** Bloc texte transmis au modèle pour un fichier lu. */
export function fileBlockText(path: string, text: string): string {
  return `<file path="${attr(path)}" lines="${countLines(text)}">\n${text}${text.endsWith("\n") ? "" : "\n"}</file>`;
}

export interface ParsedFile {
  path: string;
  lines: number;
  text: string;
}

/** Inverse de `fileBlockText` ; `null` si le texte n'est pas un fichier joint. */
export function parseFileBlock(raw: string): ParsedFile | null {
  const m = /^<file path="([^"]*)" lines="(\d+)">\n([\s\S]*?)\n?<\/file>$/.exec(raw);
  if (!m) return null;
  return { path: unattr(m[1]!), lines: Number(m[2]), text: m[3]! };
}

/** Sépare un message utilisateur : texte saisi / blocs joints (fichiers, images). */
export function splitUserContent(content: ContentBlock[]): { text: string; attachments: ContentBlock[] } {
  const attachments: ContentBlock[] = [];
  const texts: string[] = [];
  for (const b of content) {
    if (b.type === "image" || (b.type === "text" && parseFileBlock(b.text))) attachments.push(b);
    else if (b.type === "text") texts.push(b.text);
  }
  return { text: texts.join("\n\n"), attachments };
}

/** Heuristique binaire : octet nul ou trop de caractères de contrôle. */
export function looksBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8192);
  let ctrl = 0;
  for (let i = 0; i < n; i++) {
    const b = bytes[i]!;
    if (b === 0) return true;
    if (b < 7 || (b > 13 && b < 32)) ctrl++;
  }
  return n > 0 && ctrl / n > 0.1;
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

let seq = 0;
function newId(): string {
  seq += 1;
  return `att-${Date.now().toString(36)}-${seq}`;
}

async function bytesOf(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

/** Lit un fichier ; `budget` = octets encore disponibles pour le message. */
export async function readFile(
  file: File,
  path: string,
  budget: number,
): Promise<Attachment | { path: string; reason: SkipReason }> {
  if (IMAGE_TYPES.has(file.type)) {
    if (file.size > LIMITS.imageBytes) return { path, reason: "tooLarge" };
    if (file.size * 1.37 > budget) return { path, reason: "limit" };
    const data = toBase64(await bytesOf(file));
    return {
      id: newId(),
      path,
      kind: "image",
      size: file.size,
      block: { type: "image", source: { type: "base64", media_type: file.type, data } },
      preview: `data:${file.type};base64,${data}`,
    };
  }
  // Documents bureautiques : extraction du texte (tableur, Word, PDF).
  if (documentKind(path)) {
    if (file.size > LIMITS.docBytes) return { path, reason: "tooLarge" };
    if (file.size > budget) return { path, reason: "limit" };
    const bytes = await bytesOf(file);
    try {
      const extracted = await extractDocument(bytes, path);
      return fileAttachment(path, file.size, extracted.replace(/\r\n?/g, "\n"));
    } catch {
      return { path, reason: "unsupported" };
    }
  }
  if (file.size > LIMITS.fileBytes) return { path, reason: "tooLarge" };
  if (file.size > budget) return { path, reason: "limit" };
  const bytes = await bytesOf(file);
  if (looksBinary(bytes)) return { path, reason: "binary" };
  const text = textFromBytes(bytes).replace(/\r\n?/g, "\n");
  return fileAttachment(path, file.size, text);
}

function fileAttachment(path: string, size: number, text: string): Attachment {
  return {
    id: newId(),
    path,
    kind: "file",
    size,
    lines: countLines(text),
    block: { type: "text", text: fileBlockText(path, text) },
  };
}

/** Taille d'une pièce jointe telle que comptée par le backend. */
export function weight(a: Attachment): number {
  return a.block.type === "image" && a.block.source.type === "base64"
    ? a.block.source.data.length
    : a.block.type === "text"
      ? a.block.text.length
      : 0;
}

interface Entry {
  file: File;
  path: string;
}

// Sous-ensemble de l'API FileSystem (webkitGetAsEntry) utilisé ici.
interface FsEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?: (ok: (f: File) => void, ko: (e: unknown) => void) => void;
  createReader?: () => { readEntries: (ok: (e: FsEntry[]) => void, ko: (e: unknown) => void) => void };
}

async function walk(entry: FsEntry, out: Entry[], max: number): Promise<void> {
  if (out.length >= max) return;
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((ok, ko) => entry.file!(ok, ko));
    out.push({ file, path: entry.fullPath.replace(/^\//, "") || entry.name });
    return;
  }
  if (!entry.isDirectory || !entry.createReader || SKIP_DIRS.has(entry.name)) return;
  const reader = entry.createReader();
  // readEntries renvoie les entrées par lots jusqu'à un lot vide.
  for (;;) {
    const batch = await new Promise<FsEntry[]>((ok, ko) => reader.readEntries(ok, ko));
    if (!batch.length) break;
    batch.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of batch) {
      if (out.length >= max) return;
      await walk(e, out, max);
    }
  }
}

/** Fichiers d'un glisser-déposer, dossiers parcourus récursivement. */
export async function entriesFromDataTransfer(dt: DataTransfer): Promise<Entry[]> {
  const out: Entry[] = [];
  const roots: FsEntry[] = [];
  const loose: File[] = [];
  for (const item of Array.from(dt.items)) {
    if (item.kind !== "file") continue;
    const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => FsEntry | null }).webkitGetAsEntry?.();
    if (entry) roots.push(entry);
    else {
      const f = item.getAsFile();
      if (f) loose.push(f);
    }
  }
  for (const r of roots) await walk(r, out, LIMITS.files + 1);
  for (const f of loose) out.push({ file: f, path: f.name });
  return out;
}

/** Fichiers d'un `<input type=file>` (dossier : `webkitRelativePath`). */
export function entriesFromFiles(files: FileList | File[]): Entry[] {
  return Array.from(files)
    .map((file) => ({ file, path: file.webkitRelativePath || file.name }))
    .filter((e) => !e.path.split("/").some((seg) => SKIP_DIRS.has(seg)));
}

/** Lit des entrées en respectant les limites (déjà jointes comprises). */
export async function readEntries(entries: Entry[], existing: Attachment[]): Promise<ReadResult> {
  const result: ReadResult = { attachments: [], skipped: [] };
  let budget = LIMITS.totalBytes - existing.reduce((s, a) => s + weight(a), 0);
  let room = LIMITS.files - existing.length;
  const known = new Set(existing.map((a) => a.path));
  for (const { file, path } of entries) {
    if (known.has(path)) continue;
    if (room <= 0) {
      result.skipped.push({ path, reason: "limit" });
      continue;
    }
    const r = await readFile(file, path, budget);
    if ("reason" in r) {
      result.skipped.push(r);
      continue;
    }
    result.attachments.push(r);
    known.add(path);
    budget -= weight(r);
    room -= 1;
  }
  return result;
}
