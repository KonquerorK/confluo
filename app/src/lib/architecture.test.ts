/**
 * Règles de lint d'architecture (skills/CLAUDE.append.md) :
 * - Chat et Code strictement séparés : aucun import croisé entre les
 *   composants du chat et ceux du mode Code ;
 * - aucune couleur en dur dans les composants : uniquement les jetons CSS
 *   (les tests et le fichier de thème `appearance.ts` sont hors périmètre).
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "..", "src");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(tsx?|css)$/.test(name)) out.push(full);
  }
  return out;
}

const COMPONENT_FILES = walk(join(SRC, "components"));
const read = (f: string) => readFileSync(f, "utf8");
const rel = (f: string) => relative(SRC, f).replace(/\\/g, "/");

/** Nom de fichier importé (dernier segment sans extension), ex. "./CodeView". */
function importName(spec: string): string {
  const last = spec.split("/").pop() ?? spec;
  return last.replace(/\.(tsx?|css)$/, "");
}

const CODE_FILES = ["components/CodeView.tsx", "components/CodeTranscript.tsx", "components/CodeContextPanel.tsx"];
const CHAT_FILES = ["components/ChatView.tsx", "components/MessageItem.tsx", "components/ContextPanel.tsx"];
const CHAT_TARGETS = ["ChatView", "MessageItem", "ContextPanel", "ImportSessions", "Sidebar"];
const CODE_TARGETS = ["CodeView", "CodeTranscript", "CodeContextPanel"];

function importsOf(source: string): string[] {
  return [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]!);
}

describe("architecture", () => {
  it("sépare strictement Chat et Code (aucun import croisé)", () => {
    for (const file of CODE_FILES) {
      const src = read(join(SRC, file));
      for (const imp of importsOf(src)) {
        const name = importName(imp);
        for (const target of CHAT_TARGETS) {
          expect(name === target, `${file} importe ${imp} (${target})`).toBe(false);
        }
      }
    }
    for (const file of CHAT_FILES) {
      const src = read(join(SRC, file));
      for (const imp of importsOf(src)) {
        const name = importName(imp);
        for (const target of CODE_TARGETS) {
          expect(name === target, `${file} importe ${imp} (${target})`).toBe(false);
        }
      }
    }
    // Le sélecteur de modèle partagé vit dans `lib/`, pas dans ChatView.
    const code = read(join(SRC, "components/CodeView.tsx"));
    expect(code).toContain('from "@/lib/modelPick"');
  });

  it("n'écrit aucune couleur hexadécimale en dur dans les composants", () => {
    const offenders: string[] = [];
    for (const file of COMPONENT_FILES) {
      const name = rel(file);
      if (name.endsWith(".test.ts") || name.endsWith(".test.tsx")) continue;
      if (name === "styles/globals.css") continue;
      const src = read(file);
      const lines = src.split("\n");
      lines.forEach((line, i) => {
        // Les commentaires peuvent mentionner une couleur à titre d'exemple.
        const code = line.replace(/\/\/.*$/, "");
        if (/#[0-9a-fA-F]{3,8}\b/.test(code) && !/href="#/.test(code) && !/id="/.test(code)) {
          offenders.push(`${name}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("utilise les jetons de mouvement et respecte reduced-motion", () => {
    const css = read(join(SRC, "styles/globals.css"));
    expect(css).toContain("prefers-reduced-motion");
    expect(css).toContain("var(--dur)");
    expect(css).toContain("var(--dur-fast)");
    for (const file of COMPONENT_FILES) {
      const src = read(file);
      if (!/\.tsx$/.test(file) || /\.test\.tsx$/.test(file)) continue;
      // Pas de transition codée en dur hors jetons (durées arbitraires Tailwind).
      expect(src, `${rel(file)} contient une durée d'animation arbitraire`).not.toMatch(/duration-\[\d+ms\]/);
    }
  });

  it("n'utilise aucun curseur de saisie (input range)", () => {
    for (const file of COMPONENT_FILES) {
      if (file.endsWith(".test.ts") || file.endsWith(".test.tsx")) continue;
      const src = read(file);
      expect(src, `${rel(file)} contient un input range`).not.toMatch(/type="range"/);
    }
  });
});
