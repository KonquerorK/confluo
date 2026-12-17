import type { ProviderConfig, ProviderKind } from "./contract";

export interface ProviderPreset {
  key: string;
  kind: ProviderKind;
  displayName: string;
  baseUrl: string;
  local: boolean;
  /** Une clé API est-elle normalement requise ? */
  needsKey: boolean;
}

/** Préréglages : pré-remplissent id / nom / URL / local. URL alignées sur le backend. */
export const PRESETS: ProviderPreset[] = [
  { key: "openai", kind: "openai", displayName: "OpenAI", baseUrl: "https://api.openai.com/v1", local: false, needsKey: true },
  { key: "anthropic", kind: "anthropic", displayName: "Anthropic", baseUrl: "https://api.anthropic.com", local: false, needsKey: true },
  { key: "ollama", kind: "ollama", displayName: "Ollama", baseUrl: "http://127.0.0.1:11434", local: true, needsKey: false },
  { key: "deepseek", kind: "openai_compatible", displayName: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", local: false, needsKey: true },
  { key: "groq", kind: "openai_compatible", displayName: "Groq", baseUrl: "https://api.groq.com/openai/v1", local: false, needsKey: true },
  { key: "mistral", kind: "openai_compatible", displayName: "Mistral", baseUrl: "https://api.mistral.ai/v1", local: false, needsKey: true },
  { key: "xai", kind: "openai_compatible", displayName: "xAI", baseUrl: "https://api.x.ai/v1", local: false, needsKey: true },
  { key: "together", kind: "openai_compatible", displayName: "Together", baseUrl: "https://api.together.xyz/v1", local: false, needsKey: true },
  { key: "fireworks", kind: "openai_compatible", displayName: "Fireworks", baseUrl: "https://api.fireworks.ai/inference/v1", local: false, needsKey: true },
  { key: "perplexity", kind: "openai_compatible", displayName: "Perplexity", baseUrl: "https://api.perplexity.ai", local: false, needsKey: true },
  { key: "openrouter", kind: "openai_compatible", displayName: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", local: false, needsKey: true },
  { key: "freepi", kind: "openai_compatible", displayName: "free-pi (inférence)", baseUrl: "https://inference.freepi.ai/v1", local: false, needsKey: true },
  { key: "lmstudio", kind: "openai_compatible", displayName: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", local: true, needsKey: false },
  { key: "llamacpp", kind: "openai_compatible", displayName: "llama.cpp server", baseUrl: "http://127.0.0.1:8080/v1", local: true, needsKey: false },
  { key: "custom", kind: "openai_compatible", displayName: "Personnalisé", baseUrl: "", local: false, needsKey: false },
];

export const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** Identifiant libre dérivé du préréglage (`groq`, `groq-2`, …). */
export function uniqueId(base: string, taken: ReadonlySet<string>): string {
  const clean = base.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 28) || "provider";
  if (!taken.has(clean)) return clean;
  for (let i = 2; ; i += 1) {
    const id = `${clean}-${i}`;
    if (!taken.has(id)) return id;
  }
}

export function configFromPreset(p: ProviderPreset, taken: ReadonlySet<string>): ProviderConfig {
  return {
    id: uniqueId(p.key === "custom" ? "custom" : p.key, taken),
    kind: p.kind,
    displayName: p.key === "custom" ? "" : p.displayName,
    baseUrl: p.baseUrl || null,
    headers: {},
    enabled: true,
    local: p.local,
  };
}

/** Validation côté UI (le backend revalide). Renvoie une clé i18n d'erreur ou null. */
export function validateProvider(c: ProviderConfig): string | null {
  if (!PROVIDER_ID_RE.test(c.id)) return "providers.errors.id";
  if (!c.displayName.trim()) return "providers.errors.name";
  const url = c.baseUrl?.trim() ?? "";
  if (c.kind === "openai_compatible" && !url) return "providers.errors.urlRequired";
  if (url && !/^https?:\/\/[^\s]+$/.test(url)) return "providers.errors.url";
  return null;
}
