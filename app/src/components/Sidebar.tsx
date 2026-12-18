import { useQueryClient } from "@tanstack/react-query";
import {
  Download,
  FileJson,
  History,
  MessageSquare,
  MoreHorizontal,
  Palette,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  Terminal,
  Trash2,
} from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { api, toAppError } from "@/lib/api";
import type { ConversationSummary } from "@/lib/contract";
import { useDebounced } from "@/lib/hooks";
import { keys, useConversations, useServerStatus } from "@/lib/queries";
import { useUi } from "@/lib/store";
import { cn, downloadText, safeFilename } from "@/lib/utils";
import { ImportSessionsDialog } from "./ImportSessions";
import { Logo } from "./Logo";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Dialog, DialogContent, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "./ui/overlay";

function Item({
  c,
  active,
  running = false,
  onSelect,
  onDelete,
}: {
  c: ConversationSummary;
  active: boolean;
  /** Session du mode Code en cours d'exécution (tour d'agent en parallèle). */
  running?: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(c.title);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: keys.allConversations });
    void qc.invalidateQueries({ queryKey: keys.conversation(c.id) });
  };

  const commit = async () => {
    setEditing(false);
    const next = title.trim();
    if (next && next !== c.title) {
      await api.renameConversation(c.id, next);
      refresh();
    } else setTitle(c.title);
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") void commit();
    if (e.key === "Escape") {
      setTitle(c.title);
      setEditing(false);
    }
  };

  const exportAs = async (format: "markdown" | "json") => {
    const text = await api.exportConversation(c.id, format);
    const ext = format === "json" ? "json" : "md";
    await downloadText(`${safeFilename(c.title)}.${ext}`, text, format === "json" ? "application/json" : "text/markdown");
  };

  return (
    <div
      className={cn(
        "cf-enter group relative flex h-8 items-center rounded-[var(--radius)] text-[0.88rem] transition-colors duration-150",
        active ? "bg-hover text-fg" : "text-muted hover:bg-hover/60 hover:text-fg",
      )}
    >
      {active ? <span className="absolute top-1.5 bottom-1.5 left-0 w-0.5 rounded bg-accent" /> : null}
      {editing ? (
        <Input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={onKey}
          maxLength={200}
          className="mx-1 h-7"
          aria-label={t("sidebar.rename")}
        />
      ) : (
        <button
          type="button"
          onClick={onSelect}
          className="flex min-w-0 flex-1 items-center gap-1.5 px-2.5 text-left"
          title={c.title}
        >
          {running ? (
            <span
              role="status"
              aria-label={t("code.running")}
              title={t("code.running")}
              className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent"
            />
          ) : null}
          <span className="truncate">{c.title}</span>
        </button>
      )}
      {editing ? null : (
        <Menu>
          <MenuTrigger asChild>
            <button
              type="button"
              className="cf-press mr-1 rounded p-1 text-faint opacity-0 transition-opacity group-hover:opacity-100 hover:text-fg focus:opacity-100 data-[state=open]:opacity-100"
              aria-label={t("sidebar.actions")}
            >
              <MoreHorizontal className="size-4" />
            </button>
          </MenuTrigger>
          <MenuContent align="start">
            <MenuItem onSelect={() => setEditing(true)}>
              <Pencil /> {t("sidebar.rename")}
            </MenuItem>
            <MenuItem
              onSelect={() => void api.setPinned(c.id, !c.pinned).then(refresh)}
            >
              {c.pinned ? <PinOff /> : <Pin />} {c.pinned ? t("sidebar.unpin") : t("sidebar.pin")}
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => void exportAs("markdown")}>
              <Download /> {t("sidebar.exportMd")}
            </MenuItem>
            <MenuItem onSelect={() => void exportAs("json")}>
              <FileJson /> {t("sidebar.exportJson")}
            </MenuItem>
            <MenuSeparator />
            <MenuItem danger onSelect={onDelete}>
              <Trash2 /> {t("common.delete")}
            </MenuItem>
          </MenuContent>
        </Menu>
      )}
    </div>
  );
}

export function Sidebar() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [query, setQuery] = useState("");
  const debounced = useDebounced(query.trim(), 200);
  const { data = [], isFetching } = useConversations(debounced);
  const active = useUi((s) => s.activeConversationId);
  const setActive = useUi((s) => s.setActiveConversation);
  const openSettings = useUi((s) => s.openSettings);
  const mode = useUi((s) => s.mode);
  const setMode = useUi((s) => s.setMode);
  const codeRunning = useUi((s) => s.codeRunning);
  const server = useServerStatus();
  const [toDelete, setToDelete] = useState<ConversationSummary | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Séparation stricte Chat / Code : les conversations `code` ne vivent que dans le mode Code.
  const scoped = data.filter((c) => (mode === "code" ? c.tags.includes("code") : !c.tags.includes("code")));
  const pinned = scoped.filter((c) => c.pinned);
  const recent = scoped.filter((c) => !c.pinned);

  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      await api.deleteConversation(toDelete.id);
      if (active === toDelete.id) setActive(null);
      qc.removeQueries({ queryKey: keys.conversation(toDelete.id) });
      await qc.invalidateQueries({ queryKey: keys.allConversations });
      setToDelete(null);
    } catch (e) {
      setError(toAppError(e).message);
    }
  };

  const section = (label: string, list: ConversationSummary[]) =>
    list.length === 0 ? null : (
      <div className="mb-3">
        <div className="px-2.5 pb-1 text-[0.72rem] font-semibold tracking-wider text-faint uppercase">{label}</div>
        {list.map((c) => (
          <Item
            key={c.id}
            c={c}
            active={c.id === active}
            running={Boolean(codeRunning[c.id])}
            onSelect={() => setActive(c.id)}
            onDelete={() => setToDelete(c)}
          />
        ))}
      </div>
    );

  const running = server.data?.running ?? false;

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-border bg-surface">
      <div className="flex h-11 items-center gap-2 px-3">
        <Logo />
        <span className="text-[0.95rem] font-semibold tracking-tight">Confluo</span>
        <div className="flex-1" />
        {mode === "chat" ? (
          <>
            <Button
              size="icon"
              variant="ghost"
              onClick={() => setImportOpen(true)}
              title={t("sessions.title")}
              aria-label={t("sessions.title")}
            >
              <History />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              onClick={() => setActive(null)}
              data-tip={t("sidebar.new")}
              data-tip-below
              aria-label={t("sidebar.new")}
            >
              <Plus />
            </Button>
          </>
        ) : null}
      </div>
      <div className="px-2 pb-2">
        <div
          role="tablist"
          aria-label={t("mode.switchLabel")}
          className="mb-2 grid grid-cols-2 gap-0.5 rounded-[var(--radius)] border border-border bg-bg p-0.5"
        >
          {(
            [
              ["chat", <MessageSquare key="c" className="size-3.5" />, t("mode.chat")],
              ["code", <Terminal key="t" className="size-3.5" />, t("mode.code")],
            ] as const
          ).map(([id, icon, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={mode === id}
              onClick={() => setMode(id)}
              className={cn(
                "cf-press flex items-center justify-center gap-1.5 rounded px-2 py-1 text-[0.8rem] transition-colors",
                mode === id ? "bg-surface-2 text-fg shadow-sm" : "text-muted hover:text-fg",
              )}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>
        {mode === "code" ? (
          <div className="mb-2 flex flex-col gap-0.5">
            <button
              type="button"
              onClick={() => setActive(null)}
              className="cf-press flex items-center gap-2 rounded px-2 py-1.5 text-left text-[0.84rem] text-fg transition-colors hover:bg-hover"
            >
              <Plus className="size-3.5 text-accent-text" /> {t("code.newSession")}
            </button>
            <button
              type="button"
              onClick={() => openSettings("appearance")}
              className="cf-press flex items-center gap-2 rounded px-2 py-1.5 text-left text-[0.84rem] text-muted transition-colors hover:bg-hover hover:text-fg"
            >
              <Palette className="size-3.5" /> {t("code.personalization")}
            </button>
          </div>
        ) : null}
        <div className="group/search relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint transition-colors duration-200 group-focus-within/search:text-accent-text" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={mode === "code" ? t("code.searchSessions") : t("sidebar.search")}
            aria-label={mode === "code" ? t("code.searchSessions") : t("sidebar.search")}
            className="h-7 pl-8 text-[0.85rem]"
          />
        </div>
      </div>
      <nav className="min-h-0 flex-1 overflow-y-auto px-1.5" aria-busy={isFetching}>
        {section(t("sidebar.pinned"), pinned)}
        {section(mode === "code" ? t("code.recentSessions") : t("sidebar.recent"), recent)}
        {scoped.length === 0 ? (
          <p className="px-3 py-6 text-center text-[0.82rem] text-faint">
            {debounced ? t("sidebar.noResults") : t(mode === "code" ? "code.emptySessions" : "sidebar.empty")}
          </p>
        ) : null}
      </nav>
      <div className="flex items-center gap-1 border-t border-border px-2 py-1.5">
        <button
          type="button"
          onClick={() => openSettings("server")}
          className="cf-press flex min-w-0 flex-1 items-center gap-2 rounded px-1.5 py-1 text-left text-[0.78rem] text-muted hover:bg-hover hover:text-fg"
          title={server.data?.url ?? undefined}
        >
          <span className={cn("size-1.5 shrink-0 rounded-full", running ? "bg-ok" : "bg-faint")} />
          <span className="truncate font-mono">
            {running ? `:${server.data?.port ?? ""}/v1` : t("server.stopped")}
          </span>
        </button>
        <Button
          size="icon"
          variant="ghost"
          onClick={() => openSettings()}
          data-tip={t("settings.title")}
          aria-label={t("settings.title")}
        >
          <Settings />
        </Button>
      </div>

      <ImportSessionsDialog open={importOpen} onClose={() => setImportOpen(false)} />

      <Dialog open={toDelete !== null} onOpenChange={(o) => !o && setToDelete(null)}>
        <DialogContent title={t("sidebar.deleteTitle")} description={toDelete?.title}>
          <div className="px-4 py-3 text-[0.88rem] text-muted">{t("sidebar.deleteConfirm")}</div>
          {error ? <p className="px-4 pb-2 text-[0.82rem] text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
            <Button variant="ghost" onClick={() => setToDelete(null)}>
              {t("common.cancel")}
            </Button>
            <Button variant="danger" onClick={() => void confirmDelete()}>
              {t("common.delete")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </aside>
  );
}
