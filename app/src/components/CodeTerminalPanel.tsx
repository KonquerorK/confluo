/**
 * Volet Terminal du mode Code : historique des commandes exécutées par
 * l'agent (`run_command`) et de leur sortie, dans l'ordre du déroulé.
 */
import { AlertTriangle, Check, Terminal } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { MessageNode } from "@/lib/contract";
import { cn } from "@/lib/utils";

export interface TerminalBlock {
  id: string;
  command: string;
  output?: string;
  isError?: boolean;
}

function commandOf(input: unknown): string {
  let obj: unknown = input;
  if (typeof input === "string") {
    try {
      obj = JSON.parse(input);
    } catch {
      return "";
    }
  }
  const command = (obj as { command?: unknown } | null)?.command;
  return typeof command === "string" ? command : "";
}

/** Extrait les couples commande / sortie de la conversation. */
export function terminalCommands(nodes: readonly MessageNode[]): TerminalBlock[] {
  const results = new Map<string, { content: string; isError: boolean }>();
  for (const n of nodes) {
    if (n.role !== "tool") continue;
    for (const b of n.content) {
      if (b.type === "tool_result") results.set(b.tool_use_id, { content: b.content, isError: b.is_error });
    }
  }
  const out: TerminalBlock[] = [];
  for (const n of nodes) {
    if (n.role !== "assistant") continue;
    for (const b of n.content) {
      if (b.type !== "tool_use" || b.name !== "run_command") continue;
      const res = results.get(b.id);
      out.push({
        id: b.id,
        command: commandOf(b.input),
        output: res?.content,
        isError: res?.isError,
      });
    }
  }
  return out;
}

export function CodeTerminalPanel({ nodes }: { nodes: readonly MessageNode[] }) {
  const { t } = useTranslation();
  const commands = terminalCommands(nodes);

  if (commands.length === 0) {
    return (
      <div className="flex flex-col gap-1.5 text-[0.76rem] text-faint">
        <p className="flex items-center gap-1.5">
          <Terminal className="size-3.5" /> {t("code.terminal.empty")}
        </p>
        <p>{t("code.terminal.hint")}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2" data-code-terminal>
      {commands.map((c, i) => (
        <div
          key={c.id || i}
          className={cn(
            "cf-enter overflow-hidden rounded-[var(--radius)] border bg-bg/60",
            c.isError ? "border-danger/40" : "border-border",
          )}
        >
          <div className="flex items-center gap-1.5 border-b border-border px-2 py-1 font-mono text-[0.72rem]">
            <span className="shrink-0 text-accent-text">$</span>
            <span className="min-w-0 flex-1 truncate text-fg" title={c.command}>
              {c.command || "—"}
            </span>
            <span className="shrink-0" aria-label={c.isError ? t("code.terminal.failed") : t("code.terminal.ok")}>
              {c.output === undefined ? null : c.isError ? (
                <AlertTriangle className="size-3 text-danger" />
              ) : (
                <Check className="size-3 text-ok" />
              )}
            </span>
          </div>
          <pre
            className={cn(
              "max-h-52 overflow-auto px-2 py-1.5 font-mono text-[0.7rem] leading-relaxed whitespace-pre-wrap",
              c.output === undefined ? "text-faint italic" : c.isError ? "text-danger" : "text-muted",
            )}
          >
            {c.output ?? t("code.terminal.running")}
          </pre>
        </div>
      ))}
    </div>
  );
}
