/**
 * Mode Code : agent qui lit/écrit des fichiers et lance des commandes dans un
 * dossier de travail, avec approbation des actions sensibles. Présentation
 * inspirée de Claude Desktop (fil d'Ariane projet / tâche, étapes regroupées
 * et repliables, indicateur d'activité avec durée et jetons).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ChevronRight,
  FileDiff,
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
import type {
  ApprovalLevel,
  Checkpoint,
  CodeApprovalRequest,
  ConversationDetail,
  MessageNode,
  TodoItem,
} from "@/lib/contract";
import { keys, useConversation, useModels, useSettings } from "@/lib/queries";
import { useUi, type StreamState } from "@/lib/store";
import { activePath } from "@/lib/tree";
import { cleanWindowsPath, cn } from "@/lib/utils";
import { AgentPicker } from "./AgentPicker";
import { CodeContextPanel } from "./CodeContextPanel";
import { CodeFilesPanel } from "./CodeFilesPanel";
import { CodeLiveTerminal } from "./CodeLiveTerminal";
import { CodePanel, type CodeEditEntry, type CodePanelTab, type DiffComment } from "./CodePanel";
import { CodeTerminalPanel } from "./CodeTerminalPanel";
import { CodeTranscript } from "./CodeTranscript";
import { Composer } from "./Composer";
import { isLocal, pickModel } from "@/lib/modelPick";
import { ModelPicker } from "./ModelPicker";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const WORKSPACE_KEY = "confluo.code.workspace";
const PANEL_KEY = "confluo.code.contextPanel";
const PANEL_WIDTH_KEY = "confluo.code.panelWidth";
const PANEL_MIN = 240;
const PANEL_MAX = 640;

function clampPanel(w: number): number {
  return Math.min(PANEL_MAX, Math.max(PANEL_MIN, Math.round(w)));
}

function loadPanelWidth(): number {
  try {
    const n = Number(localStorage.getItem(PANEL_WIDTH_KEY));
    return Number.isFinite(n) && n >= PANEL_MIN ? clampPanel(n) : 320;
  } catch {
    return 320;
  }
}
const APPROVAL_KEY = "confluo.code.approvalLevel";
const FILES_KEY = "confluo.code.contextFiles";
const AGENT_KEY = "confluo.code.agent";

function loadAgentId(): string | null {
  try {
    return localStorage.getItem(AGENT_KEY) || null;
  } catch {
    return null;
  }
}

function agentOf(tags: string[]): string | null {
  const t = tags.find((x) => x.startsWith("agent:"));
  return t ? t.slice("agent:".length) : null;
}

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

function isTodo(v: unknown): v is TodoItem {
  if (!v || typeof v !== "object") return false;
  const x = v as { content?: unknown; status?: unknown };
  return (
    typeof x.content === "string" &&
    (x.status === "pending" || x.status === "in_progress" || x.status === "completed")
  );
}

/** Liste de tâches d'un appel `todo_write` (objet ou JSON en chaîne). */
function parseTodoInput(input: unknown): TodoItem[] {
  let obj: unknown = input;
  if (typeof input === "string") {
    try {
      obj = JSON.parse(input);
    } catch {
      return [];
    }
  }
  const list = (obj as { todos?: unknown } | null)?.todos;
  return Array.isArray(list) ? list.filter(isTodo) : [];
}

/** Carte d'approbation d'un outil : autoriser, toujours, ou refuser avec motif. */
function CodeApprovalCard({
  request,
  onAnswer,
}: {
  request: CodeApprovalRequest;
  onAnswer: (decision: "allow" | "always" | "deny", message?: string) => void;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[0.72rem] font-semibold tracking-wider text-warn uppercase">
            {t("code.approvalTitle")} · {request.tool}
          </div>
          <div className="truncate font-mono text-[0.82rem] text-fg" title={request.summary}>
            {request.summary}
          </div>
        </div>
        <Button size="sm" variant="accent" onClick={() => onAnswer("allow")}>
          {t("code.allow")}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onAnswer("always")}>
          {t("code.always")}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onAnswer("deny", reason.trim() || undefined)}>
          {t("code.deny")}
        </Button>
      </div>
      <Input
        aria-label={t("code.denyReason")}
        placeholder={t("code.denyReason")}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        className="h-7 text-[0.8rem]"
      />
    </div>
  );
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
  /** Corrections en file d'orientation par conversation (émises par l'agent). */
  const [queuedByConv, setQueuedByConv] = useState<Record<string, string[]>>({});
  /** Panneau latéral à onglets : onglet actif (Contexte par défaut). */
  const [panelTab, setPanelTab] = useState<CodePanelTab>("context");
  const [panelWidth, setPanelWidth] = useState(loadPanelWidth);
  const setCodeRunning = useUi((s) => s.setCodeRunning);
  /** Éditions, tâches et points de contrôle reçus en direct (`code:event`). */
  const [liveEdits, setLiveEdits] = useState<(CodeEditEntry & { conversationId: string })[]>([]);
  const [liveTodos, setLiveTodos] = useState<Record<string, TodoItem[]>>({});
  const [liveCheckpoints, setLiveCheckpoints] = useState<Checkpoint[]>([]);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [restored, setRestored] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(() => {
    try {
      return localStorage.getItem(PANEL_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const [approvalLevel, setApprovalLevel] = useState<ApprovalLevel>(loadApprovalLevel);
  /** Fournisseur d'agent sélectionné (ACP / CLI) ; `null` = modèle Confluo. */
  const [agentId, setAgentId] = useState<string | null>(loadAgentId);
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
      localStorage.setItem(PANEL_WIDTH_KEY, String(panelWidth));
    } catch {
      /* stockage indisponible */
    }
  }, [panelWidth]);

  // Redimensionnement du volet latéral (poignée à la souris ou au clavier).
  const startResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = panelWidth;
      const move = (ev: PointerEvent) => setPanelWidth(clampPanel(startW - (ev.clientX - startX)));
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    },
    [panelWidth],
  );

  const resizeByKey = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      setPanelWidth((w) => clampPanel(w + 16));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      setPanelWidth((w) => clampPanel(w - 16));
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(APPROVAL_KEY, approvalLevel);
    } catch {
      /* stockage indisponible */
    }
  }, [approvalLevel]);

  useEffect(() => {
    try {
      if (agentId) localStorage.setItem(AGENT_KEY, agentId);
      else localStorage.removeItem(AGENT_KEY);
    } catch {
      /* stockage indisponible */
    }
  }, [agentId]);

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

  // Le tag `agent:<id>` d'une session restaure le moteur qui l'a créée.
  useEffect(() => {
    if (!conv.data) return;
    const tags = conv.data.conversation.tags;
    const a = agentOf(tags);
    if (a) setAgentId(a);
    else if (tags.includes("code")) setAgentId(null);
  }, [convId, conv.data]);

  useEffect(() => {
    let alive = true;
    const offs: (() => void)[] = [];
    void on("code:approval", (a) => {
      if (alive) setApprovals((s) => [...s, a]);
    }).then((off) => (alive ? offs.push(off) : off()));
    void on("code:event", (e) => {
      if (!alive) return;
      if (e.kind === "queue") {
        setQueuedByConv((m) => ({ ...m, [e.conversationId]: e.pending }));
        void qc.invalidateQueries({ queryKey: keys.conversation(e.conversationId) });
      } else if (e.kind === "edit") {
        const key = `${e.messageId}:${e.path}:${e.diff}`;
        setLiveEdits((prev) =>
          prev.some((x) => x.conversationId === e.conversationId && x.key === key)
            ? prev
            : [
                ...prev,
                {
                  conversationId: e.conversationId,
                  key,
                  path: e.path,
                  added: e.added,
                  removed: e.removed,
                  diff: e.diff,
                },
              ],
        );
      } else if (e.kind === "todos") {
        setLiveTodos((m) => ({ ...m, [e.conversationId]: e.todos }));
        void qc.invalidateQueries({ queryKey: ["code-events", e.conversationId] });
      } else if (e.kind === "checkpoint") {
        setLiveCheckpoints((prev) =>
          prev.some((c) => c.id === e.checkpoint.id) ? prev : [...prev, e.checkpoint],
        );
        void qc.invalidateQueries({ queryKey: ["code-checkpoints", e.conversationId] });
      } else if (e.kind === "finished") {
        setCodeRunning(e.conversationId, false);
        void qc.invalidateQueries({ queryKey: ["code-events", e.conversationId] });
        void qc.invalidateQueries({ queryKey: ["code-checkpoints", e.conversationId] });
        void qc.invalidateQueries({ queryKey: keys.conversation(e.conversationId) });
        void qc.invalidateQueries({ queryKey: keys.allConversations });
      }
    }).then((off) => (alive ? offs.push(off) : off()));
    return () => {
      alive = false;
      for (const off of offs) off();
    };
  }, [qc, setCodeRunning]);

  const privacy = settings.data?.privacyMode ?? false;
  const modelList = useMemo(() => models.data ?? [], [models.data]);
  const model = pickModel(modelList, [selectedModel, conv.data?.conversation.model], privacy);
  const agentsQ = useQuery({ queryKey: ["agents"], queryFn: api.agentsList });
  const agents = useMemo(() => agentsQ.data ?? [], [agentsQ.data]);
  const agent = useMemo(() => agents.find((a) => a.id === agentId) ?? null, [agents, agentId]);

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
    setRestoreError(null);
    setRestored(null);
    setRestoring(null);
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
  const queued = queuedByConv[activeId ?? ""] ?? [];

  // ---- Journal d'événements et points de contrôle de la session ----
  const eventsQ = useQuery({
    queryKey: ["code-events", activeId],
    queryFn: () => api.codeEvents(activeId ?? ""),
    enabled: activeId !== null,
  });
  const checkpointsQ = useQuery({
    queryKey: ["code-checkpoints", activeId],
    queryFn: () => api.codeCheckpoints(activeId ?? ""),
    enabled: activeId !== null,
  });

  const persistedEdits = useMemo<CodeEditEntry[]>(() => {
    const out: CodeEditEntry[] = [];
    for (const ev of eventsQ.data ?? []) {
      if (ev.kind !== "edit") continue;
      const p = (ev.payload ?? {}) as { path?: unknown; added?: unknown; removed?: unknown; diff?: unknown };
      if (typeof p.path !== "string") continue;
      const diff = typeof p.diff === "string" ? p.diff : "";
      out.push({
        key: `${ev.messageId ?? ""}:${p.path}:${diff}`,
        path: p.path,
        added: typeof p.added === "number" ? p.added : 0,
        removed: typeof p.removed === "number" ? p.removed : 0,
        diff,
      });
    }
    return out;
  }, [eventsQ.data]);

  const persistedTodos = useMemo<TodoItem[]>(() => {
    const evs = eventsQ.data ?? [];
    for (let i = evs.length - 1; i >= 0; i -= 1) {
      const ev = evs[i]!;
      if (ev.kind !== "todos") continue;
      const list = (ev.payload as { todos?: unknown } | null)?.todos;
      if (Array.isArray(list)) {
        const valid = list.filter(isTodo);
        if (valid.length) return valid;
      }
    }
    return [];
  }, [eventsQ.data]);

  const allEdits = useMemo<CodeEditEntry[]>(() => {
    const seen = new Set(persistedEdits.map((e) => e.key));
    const live = liveEdits
      .filter((e) => e.conversationId === activeId && !seen.has(e.key))
      .map((e) => ({ key: e.key, path: e.path, added: e.added, removed: e.removed, diff: e.diff }));
    return [...persistedEdits, ...live];
  }, [persistedEdits, liveEdits, activeId]);
  const totalAdded = allEdits.reduce((n, e) => n + e.added, 0);
  const totalRemoved = allEdits.reduce((n, e) => n + e.removed, 0);

  const todos = useMemo<TodoItem[]>(() => {
    const live = activeId ? liveTodos[activeId] : undefined;
    if (live && live.length) return live;
    if (persistedTodos.length) return persistedTodos;
    // Repli : dernier appel `todo_write` du transcript (sans journal).
    for (let i = path.length - 1; i >= 0; i -= 1) {
      const node = path[i]!;
      if (node.role !== "assistant") continue;
      for (let j = node.content.length - 1; j >= 0; j -= 1) {
        const b = node.content[j]!;
        if (b.type !== "tool_use" || b.name !== "todo_write") continue;
        const list = parseTodoInput(b.input);
        if (list.length) return list;
      }
    }
    return [];
  }, [activeId, liveTodos, persistedTodos, path]);

  const checkpoints = useMemo<Checkpoint[]>(() => {
    const map = new Map<string, Checkpoint>();
    for (const c of checkpointsQ.data ?? []) map.set(c.id, c);
    for (const c of liveCheckpoints) {
      if (c.conversationId === activeId && !map.has(c.id)) map.set(c.id, c);
    }
    return [...map.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }, [checkpointsQ.data, liveCheckpoints, activeId]);

  const restoreCheckpoint = useCallback(
    async (checkpointId: string) => {
      if (!activeId || !workspace.trim()) return;
      setRestoring(checkpointId);
      setRestoreError(null);
      try {
        await api.codeRestore(activeId, checkpointId, workspace.trim());
        setRestored(checkpointId);
        void qc.invalidateQueries({ queryKey: ["code-checkpoints", activeId] });
        void qc.invalidateQueries({ queryKey: keys.conversation(activeId) });
      } catch (e) {
        setRestoreError(toAppError(e).message);
      } finally {
        setRestoring(null);
      }
    },
    [activeId, workspace, qc],
  );

  const answer = useCallback(
    async (a: CodeApprovalRequest, decision: "allow" | "always" | "deny", message?: string) => {
      setApprovals((s) => s.filter((x) => x.requestId !== a.requestId));
      try {
        await api.codeApprove(a.requestId, decision, message);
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
    if (!model && !agent) return;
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
      }
      const parent = path.at(-1)?.id ?? null;
      const res = await api.codeSend({
        conversationId: id,
        parentId: parent,
        text,
        model: model ?? "",
        workspace: workspace.trim(),
        contextFiles,
        approvalLevel,
        agentId: agent?.id ?? null,
      });
      if (res.userMessage) {
        qc.setQueryData<ConversationDetail>(keys.conversation(id), (d) =>
          d
            ? { ...d, messages: [...d.messages, res.userMessage!], activeLeafId: res.userMessage!.id }
            : d,
        );
        setCodeRunning(id, true);
      }
      void qc.invalidateQueries({ queryKey: keys.conversation(id) });
      void qc.invalidateQueries({ queryKey: keys.allConversations });
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setPending(false);
    }
  };

  // Commentaire de diff : envoyé comme message (mis en file si un tour tourne déjà).
  const commentDiff = (c: DiffComment) => {
    const lineText = c.text.length > 160 ? `${c.text.slice(0, 160)}…` : c.text;
    return send(
      t("code.comment.prompt", {
        path: c.path,
        line: c.line,
        lineText,
        body: c.body.trim(),
      }),
    );
  };

  const modelEntry = modelList.find((m) => m.id === model);
  const picker = (
    <span className="flex min-w-0 items-center gap-1">
      {agents.length > 0 ? (
        <AgentPicker agents={agents} value={agentId} onChange={setAgentId} />
      ) : null}
      {agent ? (
        <span className="truncate rounded-full bg-accent-soft px-2 py-0.5 text-[0.72rem] text-accent-text">
          {t("code.agent.active", { label: agent.label })}
        </span>
      ) : (
        <ModelPicker models={modelList} value={model} onChange={setModel} privacyMode={privacy} />
      )}
    </span>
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
          {allEdits.length > 0 ? (
            <button
              type="button"
              onClick={() => {
                setPanelTab("diff");
                setPanelOpen(true);
              }}
              aria-label={t("code.panel.diffOpen", { added: totalAdded, removed: totalRemoved })}
              data-tip={t("code.panel.diffOpen", { added: totalAdded, removed: totalRemoved })}
              data-tip-below
              className="cf-press flex h-7 shrink-0 items-center gap-1 rounded-[var(--radius)] border border-border bg-surface px-2 font-mono text-[0.72rem] tabular-nums transition-colors hover:border-border-strong"
            >
              <FileDiff className="size-3.5 text-faint" />
              <span className="text-ok">+{totalAdded}</span>
              <span className="text-danger">−{totalRemoved}</span>
            </button>
          ) : null}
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
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t("code.panel.resize")}
            aria-valuenow={panelWidth}
            aria-valuemin={PANEL_MIN}
            aria-valuemax={PANEL_MAX}
            tabIndex={0}
            onPointerDown={startResize}
            onKeyDown={resizeByKey}
            className="w-1.5 shrink-0 cursor-col-resize touch-none bg-transparent transition-colors duration-200 hover:bg-accent/40 focus-visible:bg-accent/60 focus-visible:outline-none"
          />
        ) : null}
        {panelOpen ? (
          <CodePanel
            tab={panelTab}
            onTab={setPanelTab}
            onClose={() => setPanelOpen(false)}
            width={panelWidth}
            onComment={(c) => void commentDiff(c)}
            files={<CodeFilesPanel workspace={workspace} />}
            terminal={
              <div className="flex flex-col gap-3">
                <CodeLiveTerminal workspace={workspace} conversationId={activeId} />
                <CodeTerminalPanel nodes={nodes} />
              </div>
            }
            edits={allEdits}
            todos={todos}
            checkpoints={checkpoints}
            onRestore={(id) => void restoreCheckpoint(id)}
            restoringId={restoring}
            restoredId={restored}
            restoreError={restoreError}
            context={
              <CodeContextPanel
                embedded
                workspace={workspace}
                files={contextFiles}
                onAddFile={addContextFile}
                onRemoveFile={removeContextFile}
                modelLabel={
                  agent
                    ? t("code.agent.contextLabel", { label: agent.label })
                    : (modelEntry?.displayName ?? model ?? "")
                }
                conversationTokens={usage.used}
                maxTokens={usage.max}
                approvalLevel={approvalLevel}
                onApprovalLevel={setApprovalLevel}
                onClose={() => setPanelOpen(false)}
              />
            }
          />
        ) : null}
      </div>

      {queue.length ? (
        <div className="mx-auto w-full max-w-3xl shrink-0 px-5">
          <div className="cf-enter mb-2 flex flex-col gap-2.5 rounded-[var(--radius)] border border-warn/50 bg-warn/10 px-3 py-2.5">
            {queue.map((a) => (
              <CodeApprovalCard
                key={a.requestId}
                request={a}
                onAnswer={(decision, message) => void answer(a, decision, message)}
              />
            ))}
          </div>
        </div>
      ) : null}

      <div className="mx-auto w-full max-w-3xl shrink-0 px-5 pb-4">
        {queued.length ? (
          <div className="mb-2 flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-border bg-surface px-3 py-2 text-[0.8rem]">
            <span className="text-muted">{t("code.queuedTitle")}</span>
            {queued.map((q, i) => (
              <span
                key={i}
                title={t("code.queuedHint")}
                className="max-w-[18rem] truncate rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[0.75rem] text-fg"
              >
                {q}
              </span>
            ))}
          </div>
        ) : null}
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
          disabled={!model && !agent}
          sendOnEnter={settings.data?.sendOnEnter ?? true}
          modelSlot={picker}
          supportsImages={false}
          autoFocus
        />
      </div>
    </main>
  );
}
