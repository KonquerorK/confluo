/**
 * Transcript du mode Code, inspiré de Claude Desktop : demande utilisateur en
 * bulle à droite, réflexion animée, étapes d'outils regroupées et repliables
 * (fichier écrit avec le nombre de lignes ajoutées, commandes, lectures…),
 * réponse en texte simple et indicateur d'activité (durée + jetons).
 */
import {
  AlertTriangle,
  Check,
  ChevronDown,
  FilePenLine,
  FileText,
  FolderOpen,
  Globe,
  ListChecks,
  Loader2,
  Plug,
  Search,
  Sparkles,
  Terminal,
  Wrench,
} from "lucide-react";
import type { TFunction } from "i18next";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { MessageNode, Usage } from "@/lib/contract";
import { splitUserContent } from "@/lib/attachments";
import { hasOpenFence } from "@/lib/files";
import { useSmoothText } from "@/lib/hooks";
import { cn, formatDuration } from "@/lib/utils";
import { FileCard } from "./FileCard";
import { Markdown } from "./Markdown";

export interface ToolStep {
  id: string;
  name: string;
  input: unknown;
  result?: { content: string; isError: boolean };
}

export type CodeItem =
  | { kind: "user"; key: string; node: MessageNode }
  | { kind: "thinking"; key: string; text: string; streaming: boolean; durationMs?: number }
  | { kind: "text"; key: string; text: string; streaming: boolean; usage?: Usage | null; node: MessageNode }
  | { kind: "notice"; key: string; node: MessageNode }
  | { kind: "steps"; key: string; steps: ToolStep[]; live: boolean };

function objectInput(input: unknown): Record<string, unknown> {
  if (input && typeof input === "object" && !Array.isArray(input)) return input as Record<string, unknown>;
  if (typeof input === "string") {
    try {
      const parsed: unknown = JSON.parse(input);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      /* entrée non JSON */
    }
  }
  return {};
}

function stringField(input: unknown, key: string): string | undefined {
  const v = objectInput(input)[key];
  return typeof v === "string" ? v : undefined;
}

function prettyJson(input: unknown): string {
  if (typeof input === "string") {
    try {
      return JSON.stringify(JSON.parse(input), null, 2);
    } catch {
      return input;
    }
  }
  try {
    return JSON.stringify(input, null, 2) ?? "";
  } catch {
    return String(input);
  }
}

/** Nombre de lignes écrites par `write_file`. */
export function writtenLines(input: unknown): number {
  const content = stringField(input, "content");
  if (!content) return 0;
  return content.split("\n").length;
}

function lineCount(text: string): number {
  return text ? text.split("\n").length : 0;
}

/** Liste de tâches d'un appel `todo_write` (objet ou JSON en chaîne). */
function todoItems(input: unknown): { content: string; status: string }[] {
  let obj: unknown = input;
  if (typeof input === "string") {
    try {
      obj = JSON.parse(input);
    } catch {
      return [];
    }
  }
  const list = (obj as { todos?: unknown } | null)?.todos;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (x): x is { content: string; status: string } =>
      !!x && typeof x === "object" && typeof (x as { content?: unknown }).content === "string",
  );
}

/** Résultats de `web_search` : titres et sources (données non fiables, jamais cliquables ici). */
function parseSearchHits(content: string): { title: string; url: string; domain: string; snippet: string }[] {
  const lines = content.split("\n");
  const hits: { title: string; url: string; domain: string; snippet: string }[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^\d+\.\s+(.*?)\s+—\s+(https?:\/\/\S+)/.exec(lines[i] ?? "");
    if (!m) continue;
    const url = m[2]!;
    let domain = url;
    try {
      domain = new URL(url).host;
    } catch {
      /* URL non analysable : garder l'URL brute */
    }
    hits.push({ title: m[1] ?? url, url, domain, snippet: (lines[i + 1] ?? "").trim() });
  }
  return hits;
}

/**
 * Transforme la suite de messages du mode Code en éléments d'affichage :
 * les appels d'outils consécutifs (et leurs résultats) sont regroupés en une
 * seule carte d'étapes, dans l'ordre du déroulé.
 */
export function buildCodeItems(
  nodes: readonly MessageNode[],
  busy: boolean,
  thinkingMs: Record<string, number> = {},
): CodeItem[] {
  const items: CodeItem[] = [];
  let pending: ToolStep[] = [];
  let pendingById = new Map<string, ToolStep>();

  const flush = () => {
    if (!pending.length) return;
    items.push({
      kind: "steps",
      key: `steps-${pending[0]!.id || items.length}`,
      steps: pending,
      live: busy && pending.some((s) => !s.result),
    });
    pending = [];
    pendingById = new Map();
  };

  for (const node of nodes) {
    if (node.role === "user") {
      flush();
      items.push({ kind: "user", key: node.id, node });
      continue;
    }
    if (node.role === "tool") {
      for (const b of node.content) {
        if (b.type === "tool_result") {
          const step = pendingById.get(b.tool_use_id);
          if (step) step.result = { content: b.content, isError: b.is_error };
        }
      }
      continue;
    }
    if (node.role !== "assistant") continue;

    const streaming = node.status === "streaming";
    const blocks = node.content;
    blocks.forEach((b, i) => {
      const isLast = i === blocks.length - 1;
      switch (b.type) {
        case "thinking":
          if (!b.text) return;
          flush();
          items.push({
            kind: "thinking",
            key: `${node.id}-t${i}`,
            text: b.text,
            streaming: streaming && isLast,
            durationMs: thinkingMs[node.id],
          });
          return;
        case "text":
          if (!b.text) return;
          flush();
          items.push({
            kind: "text",
            key: `${node.id}-x${i}`,
            text: b.text,
            streaming: streaming && isLast,
            usage: isLast ? node.usage : null,
            node,
          });
          return;
        case "tool_use": {
          const step: ToolStep = { id: b.id, name: b.name, input: b.input };
          pending.push(step);
          if (b.id) pendingById.set(b.id, step);
          return;
        }
        default:
          return;
      }
    });
    if (node.status === "error" || node.status === "cancelled") {
      flush();
      items.push({ kind: "notice", key: `${node.id}-n`, node });
    }
  }
  flush();
  return items;
}

function Chevron({ open }: { open: boolean }) {
  return (
    <ChevronDown
      className={cn("size-3.5 shrink-0 text-faint transition-transform duration-200", open && "rotate-180")}
    />
  );
}

function CodeThinking({
  text,
  streaming,
  durationMs,
}: {
  text: string;
  streaming: boolean;
  durationMs?: number;
}) {
  const { t, i18n } = useTranslation();
  const shown = useSmoothText(text, streaming);
  const [open, setOpen] = useState(streaming);
  // Ouvert pendant la réflexion, se replie dès qu'elle se termine.
  useEffect(() => setOpen(streaming), [streaming]);
  const label = streaming
    ? t("code.thinkingNow")
    : durationMs !== undefined
      ? t("code.thinkingFor", { duration: formatDuration(durationMs, i18n.language) })
      : t("message.thought");
  return (
    <div className="cf-enter rounded-[var(--radius)] border border-border bg-surface/70">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="cf-press flex w-full items-center gap-2 px-3 py-2 text-left text-[0.82rem] text-muted hover:text-fg"
      >
        <Sparkles className={cn("size-3.5 shrink-0", streaming && "animate-pulse text-accent-text")} />
        <span className={cn("min-w-0 flex-1 truncate", streaming && "cf-shimmer-text font-medium text-fg")}>{label}</span>
        {streaming ? <ThinkingDots /> : null}
        <Chevron open={open} />
      </button>
      {open ? (
        <div
          className={cn(
            "border-t border-border px-3 py-2 text-[0.86rem] whitespace-pre-wrap text-muted",
            streaming && "stream-caret",
          )}
        >
          {shown}
        </div>
      ) : null}
    </div>
  );
}

function ThinkingDots() {
  return (
    <span className="cf-dots" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

function CodeText({ text, streaming }: { text: string; streaming: boolean }) {
  const shown = useSmoothText(text, streaming);
  const writing = streaming || shown.length < text.length;
  const inline = writing && !hasOpenFence(shown);
  return (
    <div className={cn(writing && "stream-live", inline && "stream-caret-inline")}>
      <Markdown text={shown} streaming={writing} />
    </div>
  );
}

interface StepMeta {
  icon: ReactNode;
  label: string;
  detail: string;
  badge?: string;
}

function stepMeta(step: ToolStep, t: TFunction): StepMeta {
  switch (step.name) {
    case "list_dir":
      return {
        icon: <FolderOpen />,
        label: t("code.toolListDir"),
        detail: stringField(step.input, "path") ?? ".",
      };
    case "read_file": {
      const path = stringField(step.input, "path") ?? "";
      const offset = objectInput(step.input).offset;
      const limit = objectInput(step.input).limit;
      const range =
        typeof offset === "number" || typeof limit === "number"
          ? ` (${typeof offset === "number" ? offset : 1}${typeof limit === "number" ? `–${(typeof offset === "number" ? offset : 1) + limit - 1}` : "+"})`
          : "";
      return { icon: <FileText />, label: t("code.toolReadFile"), detail: `${path}${range}` };
    }
    case "write_file": {
      const lines = writtenLines(step.input);
      return {
        icon: <FilePenLine />,
        label: t("code.toolWriteFile"),
        detail: stringField(step.input, "path") ?? "",
        badge: lines > 0 ? t("code.linesAdded", { count: lines }) : undefined,
      };
    }
    case "edit_file": {
      const removed = lineCount(stringField(step.input, "old_string") ?? "");
      const added = lineCount(stringField(step.input, "new_string") ?? "");
      return {
        icon: <FilePenLine />,
        label: t("code.toolEditFile"),
        detail: stringField(step.input, "path") ?? "",
        badge: added + removed > 0 ? `+${added} −${removed}` : undefined,
      };
    }
    case "glob":
      return {
        icon: <Search />,
        label: t("code.toolGlob"),
        detail: stringField(step.input, "pattern") ?? "",
      };
    case "grep": {
      const pattern = stringField(step.input, "pattern") ?? "";
      const where = stringField(step.input, "path");
      return {
        icon: <Search />,
        label: t("code.toolGrep"),
        detail: where && where !== "." ? `${pattern} · ${where}` : pattern,
      };
    }
    case "todo_write": {
      const list = todoItems(step.input);
      return {
        icon: <ListChecks />,
        label: t("code.toolTodoWrite"),
        detail: t("code.todoCount", { count: list.length }),
      };
    }
    case "web_search":
      return {
        icon: <Globe />,
        label: t("code.toolWebSearch"),
        detail: stringField(step.input, "query") ?? "",
      };
    case "web_fetch":
      return {
        icon: <Globe />,
        label: t("code.toolWebFetch"),
        detail: stringField(step.input, "url") ?? "",
      };
    case "run_command":
      return {
        icon: <Terminal />,
        label: t("code.toolRunCommand"),
        detail: stringField(step.input, "command") ?? "",
      };
    default: {
      if (step.name.startsWith("mcp__")) {
        const [, server = "", ...rest] = step.name.split("__");
        return { icon: <Plug />, label: t("code.toolMcp"), detail: `${server} · ${rest.join("__")}` };
      }
      return { icon: <Wrench />, label: t("code.toolGeneric"), detail: step.name };
    }
  }
}

function SearchResultList({
  step,
  result,
}: {
  step: ToolStep;
  result: { content: string; isError: boolean };
}) {
  const { t } = useTranslation();
  const hits = step.name === "web_search" && !result.isError ? parseSearchHits(result.content) : [];
  if (hits.length > 0) {
    return (
      <div className="flex flex-col gap-1.5">
        <div className="text-[0.7rem] text-faint">{t("code.webResults", { count: hits.length })}</div>
        <ul className="flex flex-col gap-1">
          {hits.map((h, i) => (
            <li key={i} className="rounded border border-border bg-bg/40 px-2 py-1">
              <div className="flex items-center gap-1.5">
                <span className="size-1.5 shrink-0 rounded-full bg-tone-2" />
                <span className="min-w-0 flex-1 truncate text-[0.76rem] text-fg" title={h.title}>
                  {h.title}
                </span>
                <span className="shrink-0 font-mono text-[0.66rem] text-faint" title={h.url}>
                  {h.domain}
                </span>
              </div>
              {h.snippet ? <p className="mt-0.5 line-clamp-2 text-[0.72rem] text-muted">{h.snippet}</p> : null}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <pre
      className={cn(
        "max-h-64 overflow-auto font-mono whitespace-pre-wrap",
        result.isError ? "text-danger" : "text-muted",
      )}
    >
      {result.content}
    </pre>
  );
}

function StepRow({ step, live }: { step: ToolStep; live: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const meta = stepMeta(step, t);
  const running = !step.result && live;
  const failed = step.result?.isError === true;
  return (
    <li className="border-t border-border first:border-t-0">
      <div className="flex items-center gap-2 px-3 py-1.5 text-[0.84rem]">
        <span
          className={cn(
            "flex size-5 shrink-0 items-center justify-center rounded [&_svg]:size-3.5",
            failed ? "bg-danger/15 text-danger" : "bg-surface-2 text-muted",
          )}
        >
          {meta.icon}
        </span>
        <span className="shrink-0 text-muted">{meta.label}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[0.8rem] text-fg" title={meta.detail}>
          {meta.detail}
        </span>
        {meta.badge ? (
          <span className="shrink-0 rounded-full bg-ok/15 px-1.5 py-0.5 font-mono text-[0.72rem] text-ok">
            {meta.badge}
          </span>
        ) : null}
        <span className="shrink-0" aria-label={running ? t("code.stepsRunning") : failed ? t("code.stepsFailed") : t("code.stepsDone")}>
          {running ? (
            <Loader2 className="size-3.5 animate-spin text-accent-text" />
          ) : failed ? (
            <AlertTriangle className="size-3.5 text-danger" />
          ) : (
            <Check className="size-3.5 text-ok" />
          )}
        </span>
        <button
          type="button"
          aria-expanded={open}
          aria-label={t("code.stepDetails")}
          title={t("code.stepDetails")}
          onClick={() => setOpen((o) => !o)}
          className="cf-press shrink-0 rounded p-0.5 text-faint hover:bg-hover hover:text-fg"
        >
          <Chevron open={open} />
        </button>
      </div>
      {open ? (
        <div className="space-y-1.5 border-t border-border bg-bg/50 px-3 py-2 text-[0.78rem]">
          <div>
            <div className="mb-0.5 text-[0.68rem] font-semibold tracking-wider text-faint uppercase">
              {t("message.toolCall")}
            </div>
            <pre className="overflow-x-auto font-mono text-muted">{prettyJson(step.input)}</pre>
          </div>
          {step.result ? (
            <div>
              <div className="mb-0.5 text-[0.68rem] font-semibold tracking-wider text-faint uppercase">
                {step.result.isError ? t("message.toolError") : t("message.toolResult")}
              </div>
              <SearchResultList step={step} result={step.result} />
            </div>
          ) : !running ? (
            <div className="text-faint">{t("code.stepNoResult")}</div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function StepGroup({ steps, live }: { steps: ToolStep[]; live: boolean }) {
  const { t } = useTranslation();
  // Dépliée pendant l'exécution, repliée une fois les étapes terminées.
  const [open, setOpen] = useState(live);
  useEffect(() => setOpen(live), [live]);
  const failed = steps.some((s) => s.result?.isError);
  return (
    <div className="cf-enter overflow-hidden rounded-[var(--radius)] border border-border bg-surface/70" data-code-steps>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="cf-press flex w-full items-center gap-2 px-3 py-2 text-left text-[0.84rem] text-muted hover:text-fg"
      >
        {live ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-accent-text" />
        ) : failed ? (
          <AlertTriangle className="size-3.5 shrink-0 text-danger" />
        ) : (
          <Check className="size-3.5 shrink-0 text-ok" />
        )}
        <span className="min-w-0 flex-1 truncate font-medium text-fg">
          {t("code.stepCount", { count: steps.length })}
        </span>
        <span className={cn("shrink-0 text-[0.76rem]", live ? "cf-shimmer-text text-accent-text" : failed ? "text-danger" : "text-muted")}>
          {live ? t("code.stepsRunning") : failed ? t("code.stepsFailed") : t("code.stepsDone")}
        </span>
        <Chevron open={open} />
      </button>
      {open ? (
        <ul className="border-t border-border">
          {steps.map((s) => (
            <StepRow key={s.id || s.name + JSON.stringify(s.input)} step={s} live={live} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Notice({ node }: { node: MessageNode }) {
  const { t } = useTranslation();
  if (node.status === "cancelled") {
    return <div className="text-[0.8rem] text-faint italic">{t("message.cancelled")}</div>;
  }
  return (
    <div className="flex items-start gap-2 rounded-[var(--radius)] border border-danger/40 bg-danger/10 px-3 py-2 text-[0.88rem]">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" />
      <div>
        <div className="text-fg">{node.error?.message ?? t("message.error")}</div>
        {node.error?.code ? <div className="mt-0.5 font-mono text-[0.75rem] text-faint">{node.error.code}</div> : null}
      </div>
    </div>
  );
}

function CodeActivity({ elapsedMs, tokens }: { elapsedMs: number; tokens: number }) {
  const { t, i18n } = useTranslation();
  return (
    <div className="cf-enter flex items-center gap-2 px-1 text-[0.82rem] text-muted" role="status" aria-live="polite">
      <span className="relative flex size-2">
        <span className="cf-ping absolute inline-flex size-2 rounded-full bg-accent opacity-60" />
        <span className="relative inline-flex size-2 rounded-full bg-accent" />
      </span>
      <span className="cf-shimmer-text font-medium text-fg">{t("code.workingNow")}</span>
      <ThinkingDots />
      <span className="ml-auto flex items-center gap-1.5 font-mono text-[0.76rem] tabular-nums text-faint">
        <span>{formatDuration(elapsedMs, i18n.language)}</span>
        {tokens > 0 ? <span>· {t("code.tokens", { count: tokens })}</span> : null}
      </span>
    </div>
  );
}

/** Chronomètre écoulé depuis le début de l'activité en cours. */
function useElapsed(running: boolean): number {
  const startedAt = useRef<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) {
      startedAt.current = null;
      return;
    }
    startedAt.current = Date.now();
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [running]);
  return running && startedAt.current !== null ? Math.max(0, now - startedAt.current) : 0;
}

export function CodeTranscript({
  nodes,
  busy,
  thinkingMs,
  liveTokens = 0,
}: {
  nodes: MessageNode[];
  busy: boolean;
  thinkingMs: Record<string, number>;
  /** Jetons produits par le flux en cours (estimation). */
  liveTokens?: number;
}) {
  const { t } = useTranslation();
  const items = useMemo(() => buildCodeItems(nodes, busy, thinkingMs), [nodes, busy, thinkingMs]);
  const elapsed = useElapsed(busy);
  const doneTokens = useMemo(
    () => nodes.reduce((n, node) => n + (node.usage?.output_tokens ?? 0), 0),
    [nodes],
  );

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-5 py-6">
      {items.map((item) => {
        switch (item.kind) {
          case "user": {
            // Bulle utilisateur propre au mode Code (aucun import depuis le chat).
            const parts = splitUserContent(item.node.content);
            return (
              <div key={item.key} className="cf-enter flex flex-col items-end gap-1" data-role="user">
                {parts.attachments.length ? (
                  <div className="flex w-full max-w-[85%] flex-wrap justify-end gap-1.5">
                    {parts.attachments.map((b, i) => (
                      <FileCard key={i} block={b} />
                    ))}
                  </div>
                ) : null}
                {parts.text ? (
                  <div className="max-w-[85%] rounded-[var(--radius)] border border-border bg-surface-2 px-3 py-2 text-[0.95rem] whitespace-pre-wrap">
                    {parts.text}
                  </div>
                ) : null}
              </div>
            );
          }
          case "thinking":
            return (
              <div key={item.key} data-role="assistant">
                <CodeThinking text={item.text} streaming={item.streaming} durationMs={item.durationMs} />
              </div>
            );
          case "text":
            return (
              <div key={item.key} data-role="assistant" className="cf-enter group flex flex-col gap-1">
                <CodeText text={item.text} streaming={item.streaming} />
                {!item.streaming && (item.usage || item.node.model) ? (
                  <div className="flex items-center gap-2 font-mono text-[0.72rem] text-faint opacity-0 transition-opacity group-hover:opacity-100">
                    {item.node.model ? <span>{item.node.model}</span> : null}
                    {item.usage ? (
                      <span title={t("message.tokens")}>
                        {item.usage.input_tokens}→{item.usage.output_tokens}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          case "steps":
            return (
              <div key={item.key} data-role="assistant">
                <StepGroup steps={item.steps} live={item.live} />
              </div>
            );
          case "notice":
            return <Notice key={item.key} node={item.node} />;
        }
      })}
      {busy ? <CodeActivity elapsedMs={elapsed} tokens={doneTokens + liveTokens} /> : null}
    </div>
  );
}
