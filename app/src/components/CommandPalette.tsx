import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Command } from "cmdk";
import { Cpu, MessageSquare, Moon, Plus, Settings } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useDebounced } from "@/lib/hooks";
import { useConversations, useModels, useSaveSettings, useSettings } from "@/lib/queries";
import { useUi } from "@/lib/store";

function Item({ onSelect, icon, children, value }: { onSelect: () => void; icon: ReactNode; children: ReactNode; value: string }) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      className="flex cursor-default items-center gap-2.5 rounded px-2.5 py-1.5 text-[0.88rem] data-[selected=true]:bg-hover [&_svg]:size-4 [&_svg]:text-faint"
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </Command.Item>
  );
}

const groupCls =
  "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[0.7rem] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-faint [&_[cmdk-group-heading]]:uppercase";

export function CommandPalette() {
  const { t } = useTranslation();
  const open = useUi((s) => s.paletteOpen);
  const setOpen = useUi((s) => s.setPaletteOpen);
  const setActive = useUi((s) => s.setActiveConversation);
  const setModel = useUi((s) => s.setModel);
  const openSettings = useUi((s) => s.openSettings);
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search.trim(), 150);
  const conversations = useConversations(debounced);
  const models = useModels();
  const { data: settings } = useSettings();
  const save = useSaveSettings();

  const run = (fn: () => void) => {
    setOpen(false);
    setSearch("");
    fn();
  };

  const toggleTheme = () => {
    if (!settings) return;
    const dark = document.documentElement.dataset.theme !== "light";
    void save({ ...settings, appearance: { ...settings.appearance, theme: dark ? "light" : "dark" } });
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/45" />
        <DialogPrimitive.Content
          className="fixed top-[14vh] left-1/2 z-50 w-[min(92vw,36rem)] -translate-x-1/2 overflow-hidden rounded-lg border border-border-strong bg-surface shadow-2xl shadow-black/50"
          aria-describedby={undefined}
        >
          <DialogPrimitive.Title className="sr-only">{t("palette.title")}</DialogPrimitive.Title>
          <Command loop shouldFilter={true}>
            <Command.Input
              value={search}
              onValueChange={setSearch}
              placeholder={t("palette.placeholder")}
              className="h-11 w-full border-b border-border bg-transparent px-4 text-[0.95rem] outline-none placeholder:text-faint"
            />
            <Command.List className="max-h-[50vh] overflow-y-auto p-1.5">
              <Command.Empty className="px-3 py-6 text-center text-[0.85rem] text-faint">{t("palette.empty")}</Command.Empty>
              <Command.Group heading={t("palette.actions")} className={groupCls}>
                <Item value="new conversation nouvelle" icon={<Plus />} onSelect={() => run(() => setActive(null))}>
                  {t("sidebar.new")}
                </Item>
                <Item value="settings réglages" icon={<Settings />} onSelect={() => run(() => openSettings())}>
                  {t("settings.title")}
                </Item>
                <Item value="theme thème toggle basculer" icon={<Moon />} onSelect={() => run(toggleTheme)}>
                  {t("palette.toggleTheme")}
                </Item>
              </Command.Group>
              {(conversations.data ?? []).length > 0 ? (
                <Command.Group heading={t("palette.conversations")} className={groupCls}>
                  {(conversations.data ?? []).slice(0, 20).map((c) => (
                    <Item key={c.id} value={`conv ${c.title} ${c.id}`} icon={<MessageSquare />} onSelect={() => run(() => setActive(c.id))}>
                      {c.title}
                    </Item>
                  ))}
                </Command.Group>
              ) : null}
              {(models.data ?? []).length > 0 ? (
                <Command.Group heading={t("palette.models")} className={groupCls}>
                  {(models.data ?? []).map((m) => (
                    <Item key={m.id} value={`model ${m.displayName} ${m.id}`} icon={<Cpu />} onSelect={() => run(() => setModel(m.id))}>
                      {m.displayName} <span className="ml-1 font-mono text-[0.75rem] text-faint">{m.id}</span>
                    </Item>
                  ))}
                </Command.Group>
              ) : null}
            </Command.List>
          </Command>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
