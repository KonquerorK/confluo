/**
 * Composition estimée de la fenêtre de contexte de la prochaine requête
 * (chemin actif de la conversation). Estimation ≈ 4 caractères par jeton,
 * recalée sur la mesure réelle du provider (`usage.input_tokens` de la
 * dernière réponse) quand elle existe. La réflexion n'est pas renvoyée au
 * modèle : elle est listée comme « différée ».
 */
import type { ContentBlock, MessageNode } from "./contract";

export type ContextCategory = "system" | "user" | "assistant" | "tools" | "attachments";

export const CONTEXT_CATEGORIES: ContextCategory[] = ["system", "user", "assistant", "tools", "attachments"];

/** Taille de fenêtre supposée quand le modèle ne la publie pas. */
export const FALLBACK_CONTEXT = 128_000;
/** Surcoût de structure par message (rôle, séparateurs). */
const MESSAGE_OVERHEAD = 4;
/** Coût forfaitaire d'une image (ordre de grandeur des providers). */
const IMAGE_TOKENS = 1_500;

export interface ContextUsage {
  /** Jetons par catégorie (entiers, total = `used`). */
  tokens: Record<ContextCategory, number>;
  used: number;
  max: number;
  /** `false` si `max` est la valeur par défaut. */
  maxKnown: boolean;
  /** Jetons de réflexion produits mais non renvoyés. */
  deferredThinking: number;
  /** `true` si recalé sur une mesure du provider. */
  measured: boolean;
}

export function estimateTokens(text: string): number {
  return text.length === 0 ? 0 : Math.ceil(text.length / 4);
}

function blockTokens(b: ContentBlock): { cat: ContextCategory | "thinking"; n: number } | null {
  switch (b.type) {
    case "text":
      return null; // dépend du rôle, traité par l'appelant
    case "image":
      return { cat: "attachments", n: IMAGE_TOKENS };
    case "tool_use":
      return { cat: "tools", n: estimateTokens(b.name) + estimateTokens(JSON.stringify(b.input ?? null)) };
    case "tool_result":
      return { cat: "tools", n: estimateTokens(b.content) };
    case "thinking":
      return { cat: "thinking", n: estimateTokens(b.text) };
  }
}

function roleCategory(role: MessageNode["role"]): ContextCategory {
  if (role === "system") return "system";
  if (role === "user") return "user";
  if (role === "tool") return "tools";
  return "assistant";
}

function emptyTokens(): Record<ContextCategory, number> {
  return { system: 0, user: 0, assistant: 0, tools: 0, attachments: 0 };
}

function accumulate(nodes: MessageNode[], into: Record<ContextCategory, number>): number {
  let thinking = 0;
  for (const n of nodes) {
    const textCat = roleCategory(n.role);
    into[textCat] += MESSAGE_OVERHEAD;
    for (const b of n.content) {
      if (b.type === "text") {
        into[textCat] += estimateTokens(b.text);
        continue;
      }
      const r = blockTokens(b);
      if (!r) continue;
      if (r.cat === "thinking") thinking += r.n;
      else into[r.cat] += r.n;
    }
  }
  return thinking;
}

/** Répartit `total` selon les proportions de `parts` (arrondi stable, somme exacte). */
function scaleTo(parts: Record<ContextCategory, number>, total: number): Record<ContextCategory, number> {
  const sum = CONTEXT_CATEGORIES.reduce((s, c) => s + parts[c], 0);
  if (sum === 0) return parts;
  const out = emptyTokens();
  let assigned = 0;
  let biggest: ContextCategory = "user";
  for (const c of CONTEXT_CATEGORIES) {
    out[c] = Math.floor((parts[c] * total) / sum);
    assigned += out[c];
    if (parts[c] > parts[biggest]) biggest = c;
  }
  out[biggest] += total - assigned;
  return out;
}

export function contextUsage(path: MessageNode[], maxContext: number | null | undefined): ContextUsage {
  const max = maxContext && maxContext > 0 ? maxContext : FALLBACK_CONTEXT;
  const estimated = emptyTokens();
  const deferredThinking = accumulate(path, estimated);
  const estimatedTotal = CONTEXT_CATEGORIES.reduce((s, c) => s + estimated[c], 0);

  // Dernière réponse ayant une mesure : `input_tokens` couvre tout ce qui la précède.
  let measuredIdx = -1;
  for (let i = path.length - 1; i >= 0; i--) {
    const u = path[i]!.usage;
    if (path[i]!.role === "assistant" && u && u.input_tokens > 0) {
      measuredIdx = i;
      break;
    }
  }
  if (measuredIdx < 0) {
    return { tokens: estimated, used: estimatedTotal, max, maxKnown: max === maxContext, deferredThinking, measured: false };
  }
  const tail = emptyTokens();
  accumulate(path.slice(measuredIdx), tail);
  const tailTotal = CONTEXT_CATEGORIES.reduce((s, c) => s + tail[c], 0);
  const used = path[measuredIdx]!.usage!.input_tokens + tailTotal;
  return {
    tokens: scaleTo(estimated, used),
    used,
    max,
    maxKnown: max === maxContext,
    deferredThinking,
    measured: true,
  };
}

/** « 100,6k » / « 1M » / « 842 » selon la langue. */
export function formatTokens(n: number, locale: string): string {
  const fmt = (v: number, unit: string) =>
    `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(v)}${unit}`;
  if (n >= 1_000_000) return fmt(n / 1_000_000, "M");
  if (n >= 1_000) return fmt(n / 1_000, "k");
  return String(Math.round(n));
}

/** Pourcentage affiché (une décimale sous 1 %, entier au-delà). */
export function formatPercent(part: number, whole: number, locale: string): string {
  if (whole <= 0) return "0 %";
  const p = (part / whole) * 100;
  const sep = locale.startsWith("fr") ? "\u202f" : "";
  const nf = (v: number, digits: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(v);
  if (p > 0 && p < 0.1) return `<${nf(0.1, 1)}${sep}%`;
  return `${nf(p, p < 1 ? 1 : 0)}${sep}%`;
}
