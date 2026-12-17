/**
 * Mode Code : agent qui lit/écrit des fichiers et lance des commandes dans un
 * dossier de travail, avec approbation des actions sensibles. Réutilise les
 * conversations, le streaming et le rendu Markdown/outils du chat.
 */
import { useQueryClient } from "@tanstack/react-query";
import { FolderOpen, PanelLeft, ShieldCheck, Terminal } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, on, toAppError } from "@/lib/api";
import type { CodeApprovalRequest, ConversationDetail, MessageNode } from "@/lib/contract";
import { keys, useConversation, useModels, useSettings } from "@/lib/queries";
import { useUi, type StreamState } from "@/lib/store";
import { activePath } from "@/lib/tree";
import { Composer } from "./Composer";
import { MessageItem } from "./MessageItem";
import { isLocal, ModelPicker } from "./ModelPicker";
import { pickModel } from "./ChatView";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const WORKSPACE_KEY = "confluo.code.workspace";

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
  return t ? t.slice(3) : null;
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
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    try {
      localStorage.setItem(WORKSPACE_KEY, workspace);
    } catch {
      /* stockage indisponible */
    }
  }, [workspace]);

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

  useEffect(() => {
    // Auto-scroll quand le contenu grandit.
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [nodes]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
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

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-bg">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        <Button size="icon" variant="ghost" onClick={toggleSidebar} aria-label={t("chat.toggleSidebar")}>
          <PanelLeft />
        </Button>
        <span className="flex items-center gap-1.5 text-[0.86rem] font-medium text-fg">
          <Terminal className="size-4 text-accent" />
          {t("mode.code")}
        </span>
        {privacy && !(modelEntry && isLocal(modelEntry)) ? (
          <span className="flex items-center gap-1 rounded-full bg-ok/15 px-2 py-0.5 text-[0.72rem] text-ok">
            <ShieldCheck className="size-3" /> {t("privacy.badge")}
          </span>
        ) : null}
        <div className="flex-1" />
        <label className="flex min-w-0 max-w-md flex-1 items-center gap-1.5 rounded-[var(--radius)] border border-border bg-surface px-2 focus-within:border-accent">
          <FolderOpen className="size-3.5 shrink-0 text-faint" />
          <Input
            aria-label={t("code.workspace")}
            value={workspace}
            onChange={(e) => setWorkspace(e.target.value)}
            placeholder={t("code.workspacePlaceholder")}
            className="h-7 min-w-0 flex-1 border-0 bg-transparent px-0 font-mono text-[0.8rem] shadow-none focus-visible:border-0"
            spellCheck={false}
          />
        </label>
      </header>

      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
        {nodes.length === 0 ? (
          <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center gap-3 px-6 text-center">
            <span className="flex size-11 items-center justify-center rounded-xl border border-border bg-surface-2">
              <Terminal className="size-5 text-accent" />
            </span>
            <h1 className="text-[1.15rem] font-semibold tracking-tight">{t("code.emptyTitle")}</h1>
            <p className="max-w-md text-[0.9rem] text-muted">{t("code.emptyText")}</p>
            <ul className="mt-1 space-y-1 text-left text-[0.82rem] text-faint">
              <li>· {t("code.tool1")}</li>
              <li>· {t("code.tool2")}</li>
              <li>· {t("code.tool3")}</li>
              <li>· {t("code.tool4")}</li>
            </ul>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-5 py-5">
            {nodes.map((n) => (
              <MessageItem
                key={n.id}
                node={n}
                streaming={n.status === "streaming"}
                sibling={{ index: 0, count: 1 }}
                thinkingMs={thinkingMs[n.id]}
                busy={busy}
                onPrev={() => {}}
                onNext={() => {}}
              />
            ))}
          </div>
        )}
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
