/**
 * Modèles de départ pour les fournisseurs d'agents du mode Code (ACP / CLI)
 * et conversions des champs texte du formulaire d'ajout.
 */
import type { AgentDefinition } from "./contract";

/** Définition vide prête pour le formulaire d'ajout. */
export function emptyAgentDraft(): AgentDefinition {
  return {
    id: "",
    kind: "acp",
    label: "",
    description: "",
    command: "",
    args: [],
    env: {},
    auth: null,
    output: "text",
    timeoutSecs: null,
  };
}

export interface AgentTemplate {
  id: string;
  labelKey: "agents.templates.rovodev" | "agents.templates.acp" | "agents.templates.cli";
  def: AgentDefinition;
}

/** Modèles prêts à l'emploi (l'utilisateur ajuste la commande si besoin). */
export const AGENT_TEMPLATES: AgentTemplate[] = [
  {
    id: "rovodev",
    labelKey: "agents.templates.rovodev",
    def: {
      id: "rovodev",
      kind: "acp",
      label: "Rovo Dev",
      description: "Agent ACP Atlassian (acli rovodev acp). Nécessite acli installé et authentifié.",
      command: "acli",
      args: ["rovodev", "acp"],
      env: {},
      auth: {
        check: ["acli", "rovodev", "auth", "status"],
        login: ["acli", "rovodev", "auth", "login"],
      },
      output: "text",
      timeoutSecs: null,
    },
  },
  {
    id: "acp-generic",
    labelKey: "agents.templates.acp",
    def: {
      id: "agent-acp",
      kind: "acp",
      label: "Agent ACP",
      description: "Agent compatible Agent Client Protocol, lancé en stdio (JSON-RPC 2.0).",
      command: "",
      args: [],
      env: {},
      auth: null,
      output: "text",
      timeoutSecs: null,
    },
  },
  {
    id: "cli-generic",
    labelKey: "agents.templates.cli",
    def: {
      id: "agent-cli",
      kind: "cli",
      label: "Agent CLI",
      description: "Enveloppe de commande : {prompt}, {cwd} et {model} sont remplacés au lancement.",
      command: "",
      args: ["{prompt}"],
      env: {},
      auth: null,
      output: "text",
      timeoutSecs: 300,
    },
  },
];

export function argsToLines(args: string[]): string {
  return args.join("\n");
}

export function linesToArgs(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

export function envToLines(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

export function linesToEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

/** Commande et arguments d'authentification (« acli rovodev auth status »). */
export function commandToLine(cmd: string[]): string {
  return cmd.join(" ");
}

export function lineToCommand(text: string): string[] {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/) : [];
}
