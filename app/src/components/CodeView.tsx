/**
 * Mode Code : agent qui lit/écrit des fichiers et lance des commandes dans un
 * dossier de travail, avec approbation des actions sensibles. Présentation
 * inspirée de Claude Desktop (fil d'Ariane projet / tâche, étapes regroupées
 * et repliables, indicateur d'activité avec durée et jetons).
 */
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ChevronRight,
  FilePenLine,
  FolderOpen,
  ListChecks,
  PanelLeft,
  PanelRight,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, on, toAppError } from "@/lib/api";
import { contextUsage, estimateTokens } from "@/lib/context";
import type { ApprovalLevel, CodeApprovalRequest, ConversationDetail, MessageNode } from "@/lib/contract";
import { keys, useConversation, useModels, useSettings } from "@/lib/queries";
import { useUi, type StreamState } from "@/lib/store";
import { activePath } from "@/lib/tree";
import { cleanWindowsPath, cn } from "@/lib/utils";
import { CodeContextPanel } from "./CodeContextPanel";
import { CodeTranscript } from "./CodeTranscript";
import { Composer } from "./Composer";
import { isLocal, pickModel } from "@/lib/modelPick";
import { ModelPicker } from "./ModelPicker";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const WORKSPACE_KEY = "confluo.code.workspace";
const PANEL_KEY = "confluo.code.contextPanel";
const APPROVAL_KEY = "confluo.code.approvalLevel";
const FILES_KEY = "confluo.code.contextFiles";

function loadFilesByWorkspace(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(FILES_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === "string");
    }
    return out;
  } catch {
    return {};
  }
}

const LEVEL_ALIASES: Record<string, ApprovalLevel> = {
  manual: "manual",
  strict: "manual",
  standard: "manual",
  acceptEdits: "acceptEdits",
  "accept-edits": "acceptEdits",
  accept_edits: "acceptEdits",
  trusted: "acceptEdits",
  plan: "plan",
  auto: "auto",
  bypass: "bypass",
};

function loadApprovalLevel(): ApprovalLevel {
  try {
    return LEVEL_ALIASES[localStorage.getItem(APPROVAL_KEY) ?? ""] ?? "manual";
  } catch {
    return "manual";
  }
}

function merge(node: MessageNode, s: StreamState | undefined): MessageNode {
  if (!s) return node;
  if (s.done) {
    return node.status === "streaming"
      ? { ...node, content: s.content, status: s.done.status, error: s.done.error }
      : node;
  }
  return node.status === "streaming" || node.content.length === 0 ? { ...node, content: s.content } : node;
}

function workspaceOf(tags: string[]): string | null {
  const t = tags.find((x) => x.startsWith("ws:"));
  return t ? cleanWindowsPath(t.slice(3)) : null;
}

/** Nom du dossier de travail (dernier segment du chemin). */
export function projectName(workspace: string): string {
  const parts = workspace.trim().split(/[\\/]+/).filter(Boolean);
  return parts.at(-1) ?? "";
}

export function CodeView() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const activeId = useUi((s) => s.activeConversationId);
  const setActive = useUi((s) => s.setActiveConversation);
  const selectedModel = useUi((s) => s.model);
  const setModel = useUi((s) => s.setModel);
  const streams = useUi((s) => s.streams);
  const thinkingMs = useUi((s) => s.thinkingMs);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const models = useModels();
  const settings = useSettings();
  const conv = useConversation(activeId);

  const [workspace, setWorkspace] = useState(() => {
    try {
      return localStorage.getItem(WORKSPACE_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [approvals, setApprovals] = useState<CodeApprovalRequest[]>([]);
  const [panelOpen, setPanelOpen] = useState(() => {
    try {
      return localStorage.getItem(PANEL_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const [approvalLevel, setApprovalLevel] = useState<ApprovalLevel>(loadApprovalLevel);
  const [filesByWorkspace, setFilesByWorkspace] = useState<Record<string, string[]>>(loadFilesByWorkspace);
  const [atBottom, setAtBottom] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    try {
      localStorage.setItem(WORKSPACE_KEY, workspace);
    } catch {
      /* stockage indisponible */
    }
  }, [workspace]);

  useEffect(() => {
    try {
      localStorage.setItem(PANEL_KEY, panelOpen ? "1" : "0");
    } catch {
      /* stockage indisponible */
    }
  }, [panelOpen]);

  useEffect(() => {
    try {
      localStorage.setItem(APPROVAL_KEY, approvalLevel);
    } catch {
      /* stockage indisponible */
    }
  }, [approvalLevel]);

  const wsKey = workspace.trim();
  const contextFiles = useMemo(() => filesByWorkspace[wsKey] ?? [], [filesByWorkspace, wsKey]);
  const setContextFiles = useCallback(
    (next: string[]) => {
      setFilesByWorkspace((m) => {
        const copy = { ...m, [wsKey]: next };
        try {
          localStorage.setItem(FILES_KEY, JSON.stringify(copy));
        } catch {
          /* stockage indisponible */
        }
        return copy;
      });
    },
    [wsKey],
  );
  const addContextFile = useCallback(
    (p: string) => {
      const clean = p.trim();
      if (!clean || contextFiles.includes(clean)) return;
      setContextFiles([...contextFiles, clean]);
    },
    [contextFiles, setContextFiles],
  );
  const removeContextFile = useCallback(
    (p: string) => setContextFiles(contextFiles.filter((f) => f !== p)),
    [contextFiles, setContextFiles],
  );

  // Dossier de travail mémorisé dans la conversation (tag `ws:`).
  const convId = conv.data?.conversation.id;
  useEffect(() => {
    const w = conv.data ? workspaceOf(conv.data.conversation.tags) : null;
    if (w) setWorkspace(w);
  }, [convId, conv.data]);

  useEffect(() => {
    let alive = true;
    const offs: (() => void)[] = [];
    void on("code:approval", (a) => {
      if (alive) setApprovals((s) => [...s, a]);
    }).then((off) => (alive ? offs.push(off) : off()));
    return () => {
      alive = false;
      for (const off of offs) off();
    };
  }, []);

  const privacy = settings.data?.privacyMode ?? false;
  const modelList = useMemo(() => models.data ?? [], [models.data]);
  const model = pickModel(modelList, [selectedModel, conv.data?.conversation.model], privacy);

  const path = useMemo(
    () => activePath(conv.data?.messages ?? [], conv.data?.activeLeafId ?? null),
    [conv.data],
  );
  // Messages de l'étape en cours pas encore connus du cache (étapes d'outils).
  const extras = useMemo(() => {
    const known = new Set(path.map((n) => n.id));
    return Object.entries(streams)
      .filter(([id, s]) => s.conversationId === activeId && !known.has(id))
      .map(
        ([id, s]): MessageNode => ({
          id,
          parentId: null,
          role: "assistant",
          content: s.content,
          model,
          status: s.done ? s.done.status : "streaming",
          error: s.done?.error ?? null,
          usage: null,
          createdAt: "",
        }),
      );
  }, [streams, activeId, path, model]);

  const nodes = useMemo(
    () => [...path.map((n) => merge(n, streams[n.id])), ...extras],
    [path, streams, extras],
  );

  const activeStream = Object.values(streams).some((s) => s.conversationId === activeId && !s.done);
  const streamingNode = nodes.find((n) => n.status === "streaming");
  const busy = activeStream || pending;

  // Jetons produits par les flux en cours (estimation, comme le panneau Contexte).
  const liveTokens = useMemo(() => {
    let n = 0;
    for (const s of Object.values(streams)) {
      if (s.conversationId !== activeId || s.done) continue;
      for (const b of s.content) {
        if (b.type === "text" || b.type === "thinking") n += estimateTokens(b.text);
        else if (b.type === "tool_use") n += estimateTokens(JSON.stringify(b.input ?? ""));
      }
    }
    return n;
  }, [streams, activeId]);

  // Auto-scroll quand le contenu grandit, sauf si l'utilisateur est remonté.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [nodes, busy]);

  useEffect(() => {
    stick.current = true;
    setAtBottom(true);
    setError(null);
  }, [activeId]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    stick.current = gap < 60;
    setAtBottom(gap < Math.max(160, el.clientHeight / 2));
  };

  const toBottom = () => {
    const el = scroller.current;
    if (!el) return;
    stick.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  const queue = approvals.filter((a) => a.conversationId === activeId);

  const answer = useCallback(
    async (a: CodeApprovalRequest, decision: "allow" | "always" | "deny") => {
      setApprovals((s) => s.filter((x) => x.requestId !== a.requestId));
      try {
        await api.codeApprove(a.requestId, decision);
      } catch (e) {
        setError(toAppError(e).message);
      }
    },
    [],
  );

  const stop = useCallback(() => {
    if (!activeId) return;
    void api.codeStop(activeId);
    if (streamingNode) void api.stopGeneration(streamingNode.id);
  }, [activeId, streamingNode]);

  const send = async (text: string) => {
    if (!model) return;
    if (!workspace.trim()) {
      setError(t("code.workspaceMissing"));
      return;
    }
    setError(null);
    stick.current = true;
    setPending(true);
    try {
      let id = activeId;
      if (!id) {
        const c = await api.createConversation(model);
        id = c.id;
        setActive(id);
        await qc.invalidateQueries({ queryKey: keys.allConversations });
      }
      const parent = path.at(-1)?.id ?? null;
      const res = await api.codeSend({
        conversationId: id,
        parentId: parent,
        text,
        model,
        workspace: workspace.trim(),
        contextFiles,
        approvalLevel,
      });
      qc.setQueryData<ConversationDetail>(keys.conversation(id), (d) =>
        d
          ? { ...d, messages: [...d.messages, res.userMessage], activeLeafId: res.userMessage.id }
          : d,
      );
      void qc.invalidateQueries({ queryKey: keys.conversation(id) });
      void qc.invalidateQueries({ queryKey: keys.allConversations });
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setPending(false);
    }
  };

  const modelEntry = modelList.find((m) => m.id === model);
  const picker = (
    <ModelPicker models={modelList} value={model} onChange={setModel} privacyMode={privacy} />
  );

  const project = projectName(workspace);
  const taskTitle = conv.data?.conversation.title?.trim() || (activeId ? t("code.untitled") : t("code.newSession"));
  const usage = useMemo(() => contextUsage(path, null), [path]);

  const cards = [
    { icon: <FolderOpen />, text: t("code.tool1") },
    { icon: <FilePenLine />, text: t("code.tool2") },
    { icon: <Terminal />, text: t("code.tool3") },
    { icon: <ListChecks />, text: t("code.tool4") },
  ];

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-bg">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        <Button
          size="icon"
          variant="ghost"
          onClick={toggleSidebar}
          aria-label={t("chat.toggleSidebar")}
          data-tip={t("chat.toggleSidebar")}
          data-tip-below
        >
          <PanelLeft />
        </Button>
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[0.88rem]">
          <label
            title={workspace || t("code.workspace")}
            className="flex h-8 min-w-0 max-w-[46%] flex-1 items-center gap-1.5 rounded-[var(--radius)] border border-border bg-surface px-2 transition-colors duration-200 focus-within:border-accent"
          >
            <FolderOpen className="size-3.5 shrink-0 text-faint" />
            <Input
              aria-label={t("code.workspace")}
              value={workspace}
              onChange={(e) => setWorkspace(e.target.value)}
              placeholder={t("code.workspacePlaceholder")}
              className="h-6 min-w-0 flex-1 border-0 bg-transparent px-0 font-mono text-[0.8rem] shadow-none focus-visible:border-0"
              spellCheck={false}
            />
          </label>
          <ChevronRight className="size-3.5 shrink-0 text-faint" />
          <span className="min-w-0 flex-1 truncate font-medium text-fg" title={project ? `${project} — ${taskTitle}` : taskTitle}>
            {taskTitle}
          </span>
          <span className="hidden shrink-0 rounded-full border border-border px-1.5 py-0.5 text-[0.66rem] font-medium tracking-wider text-muted uppercase sm:inline">
            {t("mode.code")}
          </span>
          <Button
            size="icon"
            variant="ghost"
            onClick={() => setPanelOpen((v) => !v)}
            aria-label={t("code.context.toggle")}
            data-tip={t("code.context.toggle")}
            data-tip-below
            aria-pressed={panelOpen}
          >
            <PanelRight />
          </Button>
          {privacy && !(modelEntry && isLocal(modelEntry)) ? (
            <span className="flex shrink-0 items-center gap-1 rounded-full bg-ok/15 px-2 py-0.5 text-[0.72rem] text-ok">
              <ShieldCheck className="size-3" /> {t("privacy.badge")}
            </span>
          ) : null}
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1">
        <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto" data-code-scroller>
          {nodes.length === 0 ? (
            <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center gap-4 px-6 text-center">
              <span className="cf-enter relative flex size-14 items-center justify-center rounded-2xl border border-border bg-surface-2 shadow-sm">
                <span className="pointer-events-none absolute -inset-1 rounded-[calc(var(--radius)+14px)] border border-accent/25" />
                <Terminal className="size-6 text-accent-text" />
              </span>
              <div>
                <h1 className="text-[1.35rem] font-semibold tracking-tight">{t("code.emptyTitle")}</h1>
                <p className="mx-auto mt-1.5 max-w-md text-[0.9rem] text-muted">{t("code.emptyText")}</p>
              </div>
              <ul className="cf-enter mt-1 grid w-full max-w-xl grid-cols-1 gap-2 text-left sm:grid-cols-2">
                {cards.map((c, i) => (
                  <li
                    key={i}
                    className={cn(
                      "cf-press flex items-start gap-2 rounded-[var(--radius)] border border-border bg-surface/70 px-3 py-2 text-[0.8rem] text-muted",
                      "transition-colors duration-200 hover:border-border-strong hover:text-fg [&_svg]:mt-0.5 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-accent-text",
                    )}
                  >
                    {c.icon}
                    <span>{c.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <CodeTranscript nodes={nodes} busy={busy} thinkingMs={thinkingMs} liveTokens={liveTokens} />
          )}
        </div>
        {!atBottom && nodes.length > 0 ? (
          <button
            type="button"
            onClick={toBottom}
            aria-label={t("code.toBottom")}
            title={t("code.toBottom")}
            className="cf-enter absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-border-strong bg-surface-2/95 px-3 py-1.5 text-[0.78rem] text-muted shadow-lg backdrop-blur hover:text-fg"
          >
            <ArrowDown className="size-3.5" />
            {t("code.toBottom")}
          </button>
        ) : null}
        </div>
        {panelOpen ? (
          <CodeContextPanel
            workspace={workspace}
            files={contextFiles}
            onAddFile={addContextFile}
            onRemoveFile={removeContextFile}
            modelLabel={modelEntry?.displayName ?? model ?? ""}
            conversationTokens={usage.used}
            maxTokens={usage.max}
            approvalLevel={approvalLevel}
            onApprovalLevel={setApprovalLevel}
            onClose={() => setPanelOpen(false)}
          />
        ) : null}
      </div>

      {queue.length ? (
        <div className="mx-auto w-full max-w-3xl shrink-0 px-5">
          <div className="cf-enter mb-2 flex flex-col gap-2 rounded-[var(--radius)] border border-warn/50 bg-warn/10 px-3 py-2.5">
            {queue.map((a) => (
              <div key={a.requestId} className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <div className="text-[0.72rem] font-semibold tracking-wider text-warn uppercase">
                    {t("code.approvalTitle")} · {a.tool}
                  </div>
                  <div className="truncate font-mono text-[0.82rem] text-fg" title={a.summary}>
                    {a.summary}
                  </div>
                </div>
                <Button size="sm" variant="accent" onClick={() => void answer(a, "allow")}>
                  {t("code.allow")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void answer(a, "always")}>
                  {t("code.always")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void answer(a, "deny")}>
                  {t("code.deny")}
                </Button>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="mx-auto w-full max-w-3xl shrink-0 px-5 pb-4">
        {error ? (
          <p role="alert" className="mb-2 rounded border border-danger/40 bg-danger/10 px-3 py-1.5 text-[0.82rem] text-danger">
            {error}
          </p>
        ) : null}
        <Composer
          key={activeId ?? "draft"}
          onSend={(text) => void send(text)}
          onStop={stop}
          streaming={busy}
          disabled={!model}
          sendOnEnter={settings.data?.sendOnEnter ?? true}
          modelSlot={picker}
          supportsImages={false}
          autoFocus
        />
      </div>
    </main>
  );
}
