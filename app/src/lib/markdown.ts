/**
 * Normalise les délimiteurs mathématiques usuels des LLM vers la syntaxe
 * remark-math, sans toucher au code (blocs clôturés et code en ligne) :
 * - `\[ … \]` et `$$ … $$` sur une ligne → bloc `$$` sur lignes séparées ;
 * - `\( … \)` → `$ … $`.
 */
export function normalizeMath(src: string): string {
  const lines = src.split("\n");
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const m = /^\s*(`{3,}|~{3,})/.exec(line);
    if (m) {
      const marker = m[1]!;
      if (fence === null) fence = marker[0]!.repeat(marker.length);
      else if (marker.startsWith(fence)) fence = null;
      out.push(line);
      continue;
    }
    if (fence !== null) {
      out.push(line);
      continue;
    }
    out.push(normalizeLine(line));
  }
  return out.join("\n");
}

function normalizeLine(line: string): string {
  // Bloc display seul sur sa ligne : $$…$$ ou \[…\].
  const display = /^(\s*)(?:\$\$(.+?)\$\$|\\\[(.+?)\\\])\s*$/.exec(line);
  if (display) {
    const body = (display[2] ?? display[3] ?? "").trim();
    return `${display[1]}$$\n${display[1]}${body}\n${display[1]}$$`;
  }
  if (line.trim() === "\\[" || line.trim() === "\\]") return line.replace(/\\[[\]]/, "$$$$");
  // Hors code en ligne : segments pairs = texte, impairs = code.
  return line
    .split(/(`+[^`]*`+)/)
    .map((seg, i) => (i % 2 === 1 ? seg : seg.replace(/\\\((.+?)\\\)/g, (_, body: string) => `$${body.trim()}$`)))
    .join("");
}
