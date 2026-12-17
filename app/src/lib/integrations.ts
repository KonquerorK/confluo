/**
 * Registre modulaire des intégrations : une entrée par client/fournisseur et
 * une seule carte générée à partir de sa spécification. Ajouter un client ne
 * demande que d'ajouter une entrée ici (+ ses clés i18n).
 */
export type IntegrationCategory = "cli" | "mcp" | "api";

export type IntegrationKind = "auto" | "mcp" | "snippet" | "generic";

export interface IntegrationSpec {
  id: string;
  name: string;
  category: IntegrationCategory;
  kind: IntegrationKind;
  /** Clé i18n de la description (peut contenir {{name}}). */
  descKey: string;
  /** Documentation officielle du client (facultative). */
  docs?: string;
  /** Commande CLI affichée après configuration (kind = auto). */
  bin?: string;
}

export const INTEGRATION_CATALOG: IntegrationSpec[] = [
  {
    id: "free-pi",
    name: "free-pi-cli",
    category: "cli",
    kind: "auto",
    descKey: "integrations.piText",
    bin: "free-pi",
  },
  {
    id: "pi",
    name: "pi",
    category: "cli",
    kind: "auto",
    descKey: "integrations.piText",
    bin: "pi",
  },
  {
    id: "rovodev",
    name: "Rovo Dev",
    category: "mcp",
    kind: "mcp",
    descKey: "integrations.rovoText",
  },
  {
    id: "claw",
    name: "Claw Code",
    category: "api",
    kind: "snippet",
    descKey: "integrations.clawText",
  },
  {
    id: "opencode",
    name: "opencode",
    category: "api",
    kind: "generic",
    descKey: "integrations.clientDesc",
    docs: "https://opencode.ai/docs",
  },
  {
    id: "continue",
    name: "Continue",
    category: "api",
    kind: "generic",
    descKey: "integrations.clientDesc",
    docs: "https://docs.continue.dev",
  },
  {
    id: "cline",
    name: "Cline",
    category: "api",
    kind: "generic",
    descKey: "integrations.clientDesc",
    docs: "https://docs.cline.bot",
  },
  {
    id: "sdk",
    name: "curl / Python (SDK)",
    category: "api",
    kind: "generic",
    descKey: "integrations.genericText",
  },
];

/** Fournisseur compatible OpenAI ajouté par l'utilisateur (sans toucher au code). */
export interface CustomIntegration {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
}

const STORAGE_KEY = "confluo.customIntegrations";

export function loadCustomIntegrations(): CustomIntegration[] {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: CustomIntegration[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      if (typeof o.id !== "string" || typeof o.name !== "string") continue;
      out.push({
        id: o.id,
        name: o.name,
        baseUrl: typeof o.baseUrl === "string" ? o.baseUrl : "",
        model: typeof o.model === "string" ? o.model : "",
      });
    }
    return out.slice(0, 32);
  } catch {
    return [];
  }
}

export function saveCustomIntegrations(list: CustomIntegration[]): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // stockage indisponible (navigation privée) : la liste reste en mémoire
  }
}

export function makeCustomIntegration(
  name: string,
  baseUrl: string,
  model: string,
): CustomIntegration {
  const slug = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const id = `custom-${slug || "fournisseur"}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    id,
    name: name.trim().slice(0, 48),
    baseUrl: baseUrl.trim().replace(/\/+$/, ""),
    model: model.trim().slice(0, 120),
  };
}

export interface SnippetSet {
  session: string;
  permanent: string;
  curl: string;
  sdk: string;
}

/** Extrais prêts à copier pour un endpoint compatible OpenAI. */
export function buildSnippets(base: string, key: string, model: string): SnippetSet {
  const session = `$env:OPENAI_BASE_URL = "${base}"\n$env:OPENAI_API_KEY = "${key}"\nclaw --model "openai/${model}"`;
  const permanent = `setx OPENAI_BASE_URL "${base}"\nsetx OPENAI_API_KEY "${key}"`;
  const curl = `curl ${base}/chat/completions \`\n  -H "Authorization: Bearer ${key}" -H "Content-Type: application/json" \`\n  -d '{"model":"${model}","messages":[{"role":"user","content":"Bonjour"}]}'`;
  const sdk = `from openai import OpenAI\nclient = OpenAI(base_url="${base}", api_key="${key}")\nclient.chat.completions.create(model="${model}", messages=[{"role": "user", "content": "Bonjour"}])`;
  return { session, permanent, curl, sdk };
}
