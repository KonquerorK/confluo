/**
 * Catalogue de serveurs MCP courants, prêts à installer en un clic. Les champs
 * demandés remplacent les jetons `{...}` dans les arguments ou l'environnement.
 */
import type { McpKind } from "./contract";

export interface McpCatalogField {
  /** Jeton remplacé dans `args` / `env`, ex. `{dir}`. */
  token: string;
  labelKey: string;
  placeholder: string;
  required: boolean;
  secret?: boolean;
}

export type McpCategory = "files" | "web" | "memory" | "data" | "code";

export interface McpCatalogEntry {
  id: string;
  name: string;
  category: McpCategory;
  kind: McpKind;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  /** Ligne de commande affichée dans la carte. */
  commandLine: string;
  fields: McpCatalogField[];
  /** Dépôt ou documentation du serveur. */
  docs: string;
}

export const MCP_CATALOG: McpCatalogEntry[] = [
  {
    id: "filesystem",
    name: "Système de fichiers",
    category: "files",
    kind: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "{dir}"],
    commandLine: "npx -y @modelcontextprotocol/server-filesystem <dossier>",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem",
    fields: [
      {
        token: "{dir}",
        labelKey: "mcp.catalog.fields.dir",
        placeholder: "C:\\Users\\Public\\Documents",
        required: true,
      },
    ],
  },
  {
    id: "git",
    name: "Git",
    category: "code",
    kind: "stdio",
    command: "uvx",
    args: ["mcp-server-git", "--repository", "{repo}"],
    commandLine: "uvx mcp-server-git --repository <dépôt>",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/git",
    fields: [
      {
        token: "{repo}",
        labelKey: "mcp.catalog.fields.repo",
        placeholder: "C:\\projets\\mon-depot",
        required: true,
      },
    ],
  },
  {
    id: "fetch",
    name: "Fetch (pages web)",
    category: "web",
    kind: "stdio",
    command: "uvx",
    args: ["mcp-server-fetch"],
    commandLine: "uvx mcp-server-fetch",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/fetch",
    fields: [],
  },
  {
    id: "memory",
    name: "Mémoire persistante",
    category: "memory",
    kind: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-memory"],
    commandLine: "npx -y @modelcontextprotocol/server-memory",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/memory",
    fields: [],
  },
  {
    id: "sequential-thinking",
    name: "Raisonnement séquentiel",
    category: "memory",
    kind: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
    commandLine: "npx -y @modelcontextprotocol/server-sequential-thinking",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking",
    fields: [],
  },
  {
    id: "sqlite",
    name: "SQLite",
    category: "data",
    kind: "stdio",
    command: "uvx",
    args: ["mcp-server-sqlite", "--db-path", "{db}"],
    commandLine: "uvx mcp-server-sqlite --db-path <base.db>",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/sqlite",
    fields: [
      {
        token: "{db}",
        labelKey: "mcp.catalog.fields.db",
        placeholder: "C:\\data\\base.db",
        required: true,
      },
    ],
  },
  {
    id: "playwright",
    name: "Playwright (navigateur)",
    category: "web",
    kind: "stdio",
    command: "npx",
    args: ["-y", "@playwright/mcp@latest"],
    commandLine: "npx -y @playwright/mcp@latest",
    docs: "https://github.com/microsoft/playwright-mcp",
    fields: [],
  },
  {
    id: "github",
    name: "GitHub",
    category: "code",
    kind: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-github"],
    env: { GITHUB_PERSONAL_ACCESS_TOKEN: "{token}" },
    commandLine: "npx -y @modelcontextprotocol/server-github",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/github",
    fields: [
      {
        token: "{token}",
        labelKey: "mcp.catalog.fields.githubToken",
        placeholder: "ghp_…",
        required: true,
        secret: true,
      },
    ],
  },
];

/** Remplace les jetons `{...}` par les valeurs saisies. */
export function fillTemplate(text: string, values: Record<string, string>): string {
  let out = text;
  for (const [token, value] of Object.entries(values)) {
    out = out.split(token).join(value);
  }
  return out;
}

/** Construit la configuration du serveur à partir du catalogue et des valeurs. */
export function catalogConfig(
  entry: McpCatalogEntry,
  values: Record<string, string>,
): {
  name: string;
  type: McpKind;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  url?: string | null;
  enabled: boolean;
} {
  const args = (entry.args ?? []).map((a) => fillTemplate(a, values));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(entry.env ?? {})) env[k] = fillTemplate(v, values);
  return {
    name: entry.id,
    type: entry.kind,
    command: entry.command ?? null,
    args,
    env,
    url: entry.url ?? null,
    enabled: true,
  };
}
