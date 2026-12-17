import { Command } from "cmdk";
import { Brain, Check, ChevronsUpDown, Cloud, Eye, HardDrive, Wrench } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ModelEntry } from "@/lib/contract";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/overlay";

export function isLocal(m: ModelEntry): boolean {
  return m.kind !== "cloud";
}

function Badges({ m }: { m: ModelEntry }) {
  const { t } = useTranslation();
  const c = m.capabilities;
  return (
    <span className="flex items-center gap-1 text-faint [&_svg]:size-3">
      {c.vision ? <Eye aria-label={t("models.vision")} /> : null}
      {c.tools ? <Wrench aria-label={t("models.tools")} /> : null}
      {c.reasoning ? <Brain aria-label={t("models.reasoning")} /> : null}
    </span>
  );
}

export function ModelPicker({
  models,
  value,
  onChange,
  privacyMode,
}: {
  models: ModelEntry[];
  value: string | null;
  onChange: (id: string) => void;
  privacyMode: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const current = models.find((m) => m.id === value);
  const groups: [string, ModelEntry[]][] = [
    [t("models.local"), models.filter(isLocal)],
    [t("models.cloud"), models.filter((m) => !isLocal(m))],
  ];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex h-7 max-w-64 items-center gap-1.5 rounded-[var(--radius)] px-2 text-[0.82rem] text-muted hover:bg-hover hover:text-fg"
          aria-label={t("models.select")}
        >
          {current ? (
            isLocal(current) ? <HardDrive className="size-3.5" /> : <Cloud className="size-3.5" />
          ) : null}
          <span className="truncate">{current?.displayName ?? value ?? t("models.none")}</span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-faint" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-80 p-0">
        <Command loop className="flex max-h-96 flex-col">
          <Command.Input
            autoFocus
            placeholder={t("models.search")}
            className="h-9 border-b border-border bg-transparent px-3 text-[0.88rem] outline-none placeholder:text-faint"
          />
          <Command.List className="overflow-y-auto p-1">
            <Command.Empty className="px-3 py-4 text-center text-[0.82rem] text-faint">{t("models.noMatch")}</Command.Empty>
            {groups.map(([label, list]) =>
              list.length === 0 ? null : (
                <Command.Group
                  key={label}
                  heading={label}
                  className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[0.7rem] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-faint [&_[cmdk-group-heading]]:uppercase"
                >
                  {list.map((m) => {
                    const blocked = privacyMode && !isLocal(m);
                    return (
                      <Command.Item
                        key={m.id}
                        value={`${m.displayName} ${m.id}`}
                        disabled={blocked}
                        onSelect={() => {
                          onChange(m.id);
                          setOpen(false);
                        }}
                        className={cn(
                          "flex cursor-default items-center gap-2 rounded px-2 py-1.5 text-[0.86rem]",
                          "data-[selected=true]:bg-hover data-[disabled=true]:opacity-40",
                        )}
                      >
                        <Check className={cn("size-3.5 shrink-0", m.id === value ? "text-accent-text" : "invisible")} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-fg">{m.displayName}</span>
                          <span className="block truncate font-mono text-[0.72rem] text-faint">{m.id}</span>
                        </span>
                        {blocked ? <span className="text-[0.7rem] text-faint">{t("privacy.blocked")}</span> : <Badges m={m} />}
                      </Command.Item>
                    );
                  })}
                </Command.Group>
              ),
            )}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
