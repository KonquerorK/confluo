/**
 * Sélecteur du moteur du mode Code : un fournisseur d'agent (ACP ou CLI) ou
 * un modèle Confluo classique.
 */
import { Command } from "cmdk";
import { Bot, Check, ChevronsUpDown } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AgentView } from "@/lib/contract";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/overlay";

export function AgentPicker({
  agents,
  value,
  onChange,
}: {
  agents: AgentView[];
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const current = agents.find((a) => a.id === value) ?? null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="cf-press flex h-7 max-w-56 items-center gap-1.5 rounded-[var(--radius)] px-2 text-[0.82rem] text-muted hover:bg-hover hover:text-fg"
          aria-label={t("code.agent.select")}
        >
          <Bot className="size-3.5 shrink-0 text-accent-text" />
          <span className="truncate">{current ? current.label : t("code.agent.none")}</span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-faint" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-72 p-0">
        <Command loop className="flex max-h-80 flex-col">
          <Command.Input
            autoFocus
            placeholder={t("code.agent.search")}
            className="h-9 border-b border-border bg-transparent px-3 text-[0.88rem] outline-none placeholder:text-faint"
          />
          <Command.List className="overflow-y-auto p-1">
            <Command.Empty className="px-3 py-4 text-center text-[0.82rem] text-faint">
              {t("code.agent.empty")}
            </Command.Empty>
            <Command.Item
              value={t("code.agent.none")}
              onSelect={() => {
                onChange(null);
                setOpen(false);
              }}
              className="flex cursor-default items-center gap-2 rounded px-2 py-1.5 text-[0.86rem] data-[selected=true]:bg-hover"
            >
              <Check className={cn("size-3.5 shrink-0", value === null ? "text-accent-text" : "invisible")} />
              <span className="min-w-0 flex-1 truncate text-fg">{t("code.agent.none")}</span>
              <span className="text-[0.7rem] text-faint">{t("code.agent.modelHint")}</span>
            </Command.Item>
            {agents.map((a) => (
              <Command.Item
                key={a.id}
                value={`${a.label} ${a.id}`}
                onSelect={() => {
                  onChange(a.id);
                  setOpen(false);
                }}
                className="flex cursor-default items-center gap-2 rounded px-2 py-1.5 text-[0.86rem] data-[selected=true]:bg-hover"
              >
                <Check className={cn("size-3.5 shrink-0", a.id === value ? "text-accent-text" : "invisible")} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-fg">{a.label}</span>
                  <span className="block truncate font-mono text-[0.72rem] text-faint">
                    {a.command} {a.args.join(" ")}
                  </span>
                </span>
                <span
                  className={cn(
                    "shrink-0 rounded-full px-1.5 py-0.5 text-[0.66rem] font-medium",
                    a.installed ? "bg-ok/15 text-ok" : "bg-warn/15 text-warn",
                  )}
                >
                  {a.kind === "acp" ? "ACP" : "CLI"}
                </span>
              </Command.Item>
            ))}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
