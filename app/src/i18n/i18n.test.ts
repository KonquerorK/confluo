import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { en } from "./en";
import { fr } from "./fr";

type Tree = { [key: string]: string | Tree };

function flatten(obj: Tree, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") out.set(key, v);
    else for (const [ck, cv] of flatten(v, key)) out.set(ck, cv);
  }
  return out;
}

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "node_modules") sourceFiles(p, acc);
    } else if ((p.endsWith(".ts") || p.endsWith(".tsx")) && !p.includes(".test.") && !p.includes("i18n")) {
      acc.push(p);
    }
  }
  return acc;
}

const frFlat = flatten(fr as unknown as Tree);
const enFlat = flatten(en as unknown as Tree);

describe("i18n", () => {
  it("a les mêmes clés en français et en anglais", () => {
    const onlyFr = [...frFlat.keys()].filter((k) => !enFlat.has(k));
    const onlyEn = [...enFlat.keys()].filter((k) => !frFlat.has(k));
    expect({ onlyFr, onlyEn }).toEqual({ onlyFr: [], onlyEn: [] });
  });

  it("définit toutes les clés utilisées dans le code (pluriels _one/_other compris)", () => {
    const root = resolve(process.cwd(), "src");
    const missing: string[] = [];
    for (const file of sourceFiles(root)) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/\bt\(\s*"([A-Za-z0-9_.-]+)"/g)) {
        const key = m[1]!;
        const ok =
          frFlat.has(key) ||
          frFlat.has(`${key}_one`) ||
          frFlat.has(`${key}_other`) ||
          // clés dynamiques construites par suffixe : la clé de base peut ne pas exister
          [...frFlat.keys()].some((k) => k.startsWith(`${key}.`));
        if (!ok) missing.push(`${key} (${file.slice(root.length + 1)})`);
      }
    }
    expect(missing).toEqual([]);
  });
});
