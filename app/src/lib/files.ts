/**
 * Fichiers produits dans les réponses : nom de fichier d'un bloc de code
 * (méta ```lang title="x" / ```lang x.ext / commentaire « file: x » en 1re
 * ligne), extension par langage, détection d'un bloc encore en écriture.
 */

const EXT: Record<string, string> = {
  bash: "sh",
  c: "c",
  cpp: "cpp",
  "c++": "cpp",
  csharp: "cs",
  cs: "cs",
  css: "css",
  csv: "csv",
  dart: "dart",
  diff: "diff",
  dockerfile: "Dockerfile",
  go: "go",
  html: "html",
  ini: "ini",
  java: "java",
  javascript: "js",
  js: "js",
  json: "json",
  jsx: "jsx",
  kotlin: "kt",
  kt: "kt",
  latex: "tex",
  lua: "lua",
  makefile: "Makefile",
  markdown: "md",
  md: "md",
  php: "php",
  powershell: "ps1",
  ps1: "ps1",
  python: "py",
  py: "py",
  r: "r",
  ruby: "rb",
  rb: "rb",
  rust: "rs",
  rs: "rs",
  scss: "scss",
  sh: "sh",
  shell: "sh",
  sql: "sql",
  svg: "svg",
  swift: "swift",
  tex: "tex",
  toml: "toml",
  ts: "ts",
  tsx: "tsx",
  typescript: "ts",
  vue: "vue",
  xml: "xml",
  yaml: "yaml",
  yml: "yml",
  zig: "zig",
  zsh: "sh",
};

/** Extension (ou nom complet pour Dockerfile/Makefile) associée au langage. */
export function extensionFor(lang: string | null): string {
  return (lang && EXT[lang.toLowerCase()]) || "txt";
}

const PATHISH = /^[\w.\-/\\]+\.[A-Za-z0-9]{1,10}$|^(Dockerfile|Makefile)$/;

/** Ne garde que le dernier segment et des caractères sûrs pour un nom de fichier. */
export function sanitizeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[^\w.-]+/g, "_").replace(/^\.+/, "");
  return clean.slice(0, 120);
}

function fromMeta(meta: string | null | undefined): string | null {
  if (!meta) return null;
  const kv = /(?:title|file|filename|name|path)\s*=\s*(?:"([^"]+)"|'([^']+)'|(\S+))/i.exec(meta);
  const v = kv ? (kv[1] ?? kv[2] ?? kv[3]) : meta.split(/\s+/).find((t) => PATHISH.test(t));
  return v ?? null;
}

function fromFirstLine(raw: string): string | null {
  const first = raw.split("\n", 1)[0]?.trim() ?? "";
  const m = /^(?:\/\/|#|--|;|\/\*|<!--)\s*(?:file(?:name)?|fichier|path)\s*:\s*([^\s*>]+)/i.exec(first);
  return m?.[1] && PATHISH.test(m[1]) ? m[1] : null;
}

/** Nom de fichier pour télécharger un bloc de code. */
export function codeFilename(lang: string | null, meta: string | null | undefined, raw: string, fallback = "code"): string {
  const explicit = fromMeta(meta) ?? fromFirstLine(raw);
  if (explicit) {
    const clean = sanitizeName(explicit);
    if (clean) return clean;
  }
  const ext = extensionFor(lang);
  return ext === "Dockerfile" || ext === "Makefile" ? ext : `${sanitizeName(fallback) || "code"}.${ext}`;
}

const MIME: Record<string, string> = {
  html: "text/html",
  css: "text/css",
  js: "text/javascript",
  json: "application/json",
  svg: "image/svg+xml",
  xml: "application/xml",
  csv: "text/csv",
  md: "text/markdown",
};

export function mimeFor(filename: string): string {
  const ext = filename.includes(".") ? filename.split(".").pop()!.toLowerCase() : "";
  return `${MIME[ext] ?? "text/plain"};charset=utf-8`;
}

/** Vrai si le texte se termine dans un bloc de code non refermé (``` ou ~~~). */
export function hasOpenFence(text: string): boolean {
  let open: string | null = null;
  for (const line of text.split("\n")) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (!m) continue;
    const fence = m[1]!;
    if (open === null) open = fence;
    else if (fence[0] === open[0] && fence.length >= open.length && line.trim() === fence) open = null;
  }
  return open !== null;
}
