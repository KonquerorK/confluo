/**
 * Panneau latéral du mode Code à onglets : Contexte, Diff (fichiers modifiés
 * avec +N −M et diff unifié), Tâches (plan de travail de l'agent) et Points de
 * contrôle (instantanés avant modification, restauration). Fermé par défaut,
 * ouvert depuis l'en-tête ou l'indicateur de modifications.
 */
import {
  Check,
  CheckCircle2,
  Circle,
  FileDiff,
  FolderTree,
  History,
  Info,
  ListTodo,
  Loader2,
  RotateCcw,
  SquareTerminal,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Checkpoint, TodoItem } from "@/lib/contract";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";

export type CodePanelTab = "context" | "files" | "diff" | "terminal" | "todos" | "checkpoints";

/** Édition d'un fichier par l'agent (événement persisté ou en direct). */
export interface CodeEditEntry {
  key: string;
  path: string;
  added: number;
  removed: number;
  diff: string;
}

export interface CodePanelProps {
  tab: CodePanelTab;
  onTab: (tab: CodePanelTab) => void;
  onClose: () => void;
  /** Largeur du volet en pixels (redimensionnable par l'utilisateur). */
  width?: number;
  context: ReactNode;
  files: ReactNode;
  terminal: ReactNode;
  edits: CodeEditEntry[];
  todos: TodoItem[];
  checkpoints: Checkpoint[];
  onRestore: (checkpointId: string) => void;
  restoringId?: string | null;
  restoredId?: string | null;
  restoreError?: string | null;
}

const MAX_DIFF_LINES = 400;

function DiffLine({ line }: { line: string }) {
  const added = line.startsWith("+") && !line.startsWith("+++");
  const removed = line.startsWith("-") && !line.startsWith("---");
  const hunk = line.startsWith("@@");
  const header = line.startsWith("+++") || line.startsWith("---");
  return (
    <div
      className={cn(
        "px-2 whitespace-pre",
        added && "bg-ok/10 text-ok",
        removed && "bg-danger/10 text-danger",
        hunk && "bg-surface-2 text-accent-text",
        (header || (!added && !removed && !hunk)) && "text-muted",
      )}
    >
      {line || " "}
    </div>
  );
}

function DiffView({ edits }: { edits: CodeEditEntry[] }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<string | null>(null);

  const files = useMemo(() => {
    const map = new Map<string, { path: string; added: number; removed: number; edits: CodeEditEntry[] }>();
    for (const e of edits) {
      const entry = map.get(e.path) ?? { path: e.path, added: 0, removed: 0, edits: [] };
      entry.added += e.added;
      entry.removed += e.removed;
      entry.edits.push(e);
      map.set(e.path, entry);
    }
    return [...map.values()];
  }, [edits]);

  const active =
    files.find((f) => f.path === selected) ?? files[0] ?? null;
  const lines = useMemo(() => {
    if (!active) return [];
    return active.edits
      .slice()
      .reverse()
      .flatMap((e) => e.diff.split("\n"));
  }, [active]);
  const shown = lines.slice(0, MAX_DIFF_LINES);

  if (!edits.length) {
    return <p className="text-[0.76rem] leading-relaxed text-faint">{t("code.panel.diffEmpty")}</p>;
  }

  return (
    <div className="flex flex-col gap-2.5" data-code-diff>
      <ul className="flex flex-col gap-1">
        {files.map((f) => (
          <li key={f.path}>
            <button
              type="button"
              aria-pressed={active?.path === f.path}
              onClick={() => setSelected(f.path)}
              className={cn(
                "cf-press flex w-full items-center gap-2 rounded-[var(--radius)] border px-2 py-1.5 text-left text-[0.74rem] transition-colors",
                active?.path === f.path
                  ? "border-border-strong bg-surface-2"
                  : "border-border bg-bg/40 hover:border-border-strong",
              )}
            >
              <FileDiff className="size-3.5 shrink-0 text-faint" />
              <span className="min-w-0 flex-1 truncate font-mono" title={f.path}>
                {f.path}
              </span>
              <span className="shrink-0 font-mono text-[0.7rem] text-ok tabular-nums">+{f.added}</span>
              <span className="shrink-0 font-mono text-[0.7rem] text-danger tabular-nums">−{f.removed}</span>
            </button>
          </li>
        ))}
      </ul>
      {active ? (
        <div className="overflow-hidden rounded-[var(--radius)] border border-border bg-bg/60">
          <div className="flex items-center gap-2 border-b border-border px-2 py-1 font-mono text-[0.7rem] text-muted">
            <span className="min-w-0 flex-1 truncate" title={active.path}>
              {active.path}
            </span>
            <span className="text-ok">+{active.added}</span>
            <span className="text-danger">−{active.removed}</span>
          </div>
          <div className="max-h-80 overflow-auto py-1 font-mono text-[0.7rem] leading-relaxed">
            {shown.map((line, i) => (
              <DiffLine key={i} line={line} />
            ))}
          </div>
          {lines.length > shown.length ? (
            <p className="border-t border-border px-2 py-1 text-[0.68rem] text-faint">
              {t("code.panel.diffTruncated", { count: lines.length })}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function TodosView({ todos }: { todos: TodoItem[] }) {
  const { t } = useTranslation();
  if (!todos.length) {
    return <p className="text-[0.76rem] leading-relaxed text-faint">{t("code.panel.todosEmpty")}</p>;
  }
  const done = todos.filter((x) => x.status === "completed").length;
  const pct = Math.round((done / todos.length) * 100);
  return (
    <div className="flex flex-col gap-2.5" data-code-todos>
      <div className="flex flex-col gap-1">
        <p className="text-[0.74rem] text-muted">
          {t("code.panel.todosProgress", { done, total: todos.length })}
        </p>
        <div
          role="progressbar"
          aria-label={t("code.panel.todos")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          className="h-1 overflow-hidden rounded-full bg-border"
        >
          <div className="cf-grow h-full rounded-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
        </div>
      </div>
      <ul className="flex flex-col gap-1.5">
        {todos.map((todo, i) => (
          <li
            key={i}
            className={cn(
              "cf-enter flex items-start gap-2 rounded-[var(--radius)] border px-2 py-1.5 text-[0.78rem]",
              todo.status === "completed"
                ? "border-border bg-bg/40 text-faint"
                : todo.status === "in_progress"
                  ? "border-accent/40 bg-accent-soft text-fg"
                  : "border-border bg-surface/60 text-fg",
            )}
          >
            <span className="mt-0.5 shrink-0">
              {todo.status === "completed" ? (
                <CheckCircle2 className="size-3.5 text-ok" />
              ) : todo.status === "in_progress" ? (
                <Loader2 className="size-3.5 animate-spin text-accent-text" />
              ) : (
                <Circle className="size-3.5 text-faint" />
              )}
            </span>
            <span className={cn("min-w-0 flex-1", todo.status === "completed" && "line-through")}>
              {todo.content}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CheckpointsView({
  checkpoints,
  onRestore,
  restoringId,
  restoredId,
  restoreError,
}: {
  checkpoints: Checkpoint[];
  onRestore: (id: string) => void;
  restoringId?: string | null;
  restoredId?: string | null;
  restoreError?: string | null;
}) {
  const { t, i18n } = useTranslation();
  const [confirmId, setConfirmId] = useState<string | null>(null);
  useEffect(() => setConfirmId(null), [restoredId, restoringId]);

  if (!checkpoints.length) {
    return <p className="text-[0.76rem] leading-relaxed text-faint">{t("code.panel.checkpointsEmpty")}</p>;
  }

  return (
    <div className="flex flex-col gap-2.5" data-code-checkpoints>
      <p className="text-[0.72rem] leading-relaxed text-faint">{t("code.panel.restoreHint")}</p>
      {restoreError ? (
        <p role="alert" className="rounded border border-danger/40 bg-danger/10 px-2 py-1.5 text-[0.74rem] text-danger">
          {restoreError}
        </p>
      ) : null}
      <ul className="flex flex-col gap-1.5">
        {checkpoints.map((cp) => {
          const busy = restoringId === cp.id;
          const done = restoredId === cp.id;
          const confirming = confirmId === cp.id;
          return (
            <li key={cp.id} className="cf-enter rounded-[var(--radius)] border border-border bg-surface/60 px-2 py-1.5">
              <div className="flex items-center gap-2">
                <History className="size-3.5 shrink-0 text-faint" />
                <span className="min-w-0 flex-1 truncate text-[0.76rem] text-fg" title={cp.label}>
                  {cp.label}
                </span>
                <span className="shrink-0 text-[0.68rem] text-faint tabular-nums">
                  {t("code.panel.filesCount", { count: cp.files.length })}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                {cp.files.slice(0, 4).map((f) => (
                  <span
                    key={f.path}
                    title={f.existed ? f.path : `${f.path} · ${t("code.panel.absent")}`}
                    className={cn(
                      "max-w-full truncate rounded bg-bg/60 px-1.5 py-px font-mono text-[0.66rem]",
                      f.existed ? "text-muted" : "text-danger",
                    )}
                  >
                    {f.path}
                    {f.existed ? "" : " ×"}
                  </span>
                ))}
                {cp.files.length > 4 ? (
                  <span className="text-[0.66rem] text-faint">+{cp.files.length - 4}</span>
                ) : null}
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-2">
                <span className="truncate text-[0.66rem] text-faint tabular-nums">
                  {cp.createdAt ? new Date(cp.createdAt).toLocaleString(i18n.language, { dateStyle: "short", timeStyle: "short" }) : ""}
                </span>
                {done ? (
                  <span className="flex items-center gap-1 text-[0.7rem] text-ok">
                    <Check className="size-3" /> {t("code.panel.restored")}
                  </span>
                ) : confirming ? (
                  <span className="flex items-center gap-1">
                    <Button size="sm" variant="accent" disabled={busy} onClick={() => onRestore(cp.id)}>
                      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw />}
                      {busy ? t("code.panel.restoring") : t("code.panel.restoreConfirm")}
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmId(null)}>
                      {t("common.cancel")}
                    </Button>
                  </span>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => setConfirmId(cp.id)}>
                    <RotateCcw /> {t("code.panel.restore")}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function CodePanel({
  tab,
  onTab,
  onClose,
  width,
  context,
  files,
  terminal,
  edits,
  todos,
  checkpoints,
  onRestore,
  restoringId,
  restoredId,
  restoreError,
}: CodePanelProps) {
  const { t } = useTranslation();
  const added = edits.reduce((n, e) => n + e.added, 0);
  const removed = edits.reduce((n, e) => n + e.removed, 0);
  const doneTodos = todos.filter((x) => x.status === "completed").length;

  const tabs: { id: CodePanelTab; label: string; icon: ReactNode; badge?: ReactNode }[] = [
    { id: "context", label: t("code.panel.context"), icon: <Info /> },
    { id: "files", label: t("code.panel.files"), icon: <FolderTree /> },
    {
      id: "diff",
      label: t("code.panel.diff"),
      icon: <FileDiff />,
      badge:
        edits.length > 0 ? (
          <span className="flex items-center gap-1 font-mono text-[0.66rem] tabular-nums">
            <span className="text-ok">+{added}</span>
            <span className="text-danger">−{removed}</span>
          </span>
        ) : undefined,
    },
    { id: "terminal", label: t("code.panel.terminal"), icon: <SquareTerminal /> },
    {
      id: "todos",
      label: t("code.panel.todos"),
      icon: <ListTodo />,
      badge:
        todos.length > 0 ? (
          <span className="rounded-full bg-surface-2 px-1.5 font-mono text-[0.64rem] text-muted tabular-nums">
            {doneTodos}/{todos.length}
          </span>
        ) : undefined,
    },
    {
      id: "checkpoints",
      label: t("code.panel.checkpoints"),
      icon: <History />,
      badge:
        checkpoints.length > 0 ? (
          <span className="rounded-full bg-surface-2 px-1.5 font-mono text-[0.64rem] text-muted tabular-nums">
            {checkpoints.length}
          </span>
        ) : undefined,
    },
  ];

  return (
    <aside
      aria-label={t("code.panel.title")}
      style={{ width: width ?? 320 }}
      className="cf-enter flex shrink-0 flex-col overflow-hidden border-l border-border bg-surface/60 text-[0.78rem]"
      data-code-panel={tab}
    >
      <div className="flex items-center gap-1 border-b border-border px-2 py-2">
        <div role="tablist" aria-label={t("code.panel.tabs")} className="flex min-w-0 flex-1 items-center gap-0.5">
          {tabs.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-label={entry.label}
              title={entry.label}
              aria-selected={tab === entry.id}
              data-tip={entry.label}
              onClick={() => onTab(entry.id)}
              className={cn(
                "cf-press flex shrink-0 items-center gap-1 rounded-[var(--radius)] px-1.5 py-1.5 text-[0.72rem] transition-colors [&_svg]:size-3.5",
                tab === entry.id
                  ? "bg-surface-2 text-fg"
                  : "text-muted hover:bg-hover hover:text-fg",
              )}
            >
              {entry.icon}
              {entry.badge}
            </button>
          ))}
        </div>
        <Button size="icon-sm" variant="ghost" aria-label={t("code.panel.close")} onClick={onClose}>
          <X />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {tab === "context" ? context : null}
        {tab === "files" ? files : null}
        {tab === "diff" ? <DiffView edits={edits} /> : null}
        {tab === "terminal" ? terminal : null}
        {tab === "todos" ? <TodosView todos={todos} /> : null}
        {tab === "checkpoints" ? (
          <CheckpointsView
            checkpoints={checkpoints}
            onRestore={onRestore}
            restoringId={restoringId}
            restoredId={restoredId}
            restoreError={restoreError}
          />
        ) : null}
      </div>
      {tab === "diff" && edits.length > 0 ? (
        <p className="border-t border-border px-3 py-1.5 text-[0.68rem] text-faint tabular-nums">
          {t("code.panel.diffSummary", { files: new Set(edits.map((e) => e.path)).size, added, removed })}
        </p>
      ) : null}
    </aside>
  );
}
