import { useQueryClient } from "@tanstack/react-query";
import { PanelLeft, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, toAppError } from "@/lib/api";
import type { ConversationDetail, MessageNode, ModelEntry } from "@/lib/contract";
import { keys, useConversation, useModels, useSettings } from "@/lib/queries";
import { useUi, type StreamState } from "@/lib/store";
import { formatPercent } from "@/lib/context";
import { buildIndex, defaultLeaf, pathTo, siblingPosition, switchSibling } from "@/lib/tree";
import { cn } from "@/lib/utils";
import { Composer } from "./Composer";
import { ContextPanel, ContextRing, useContextUsage } from "./ContextPanel";
import { Logo } from "./Logo";
import { MessageItem } from "./MessageItem";
import { isLocal, ModelPicker } from "./ModelPicker";
import { Onboarding } from "./Onboarding";
import { Button } from "./ui/button";

/** Superpose l'état de streaming local au nœud serveur. */
function merge(node: MessageNode, s: StreamState | undefined): MessageNode {
  if (!s) return node;
  if (node.status !== "streaming" && !s.done) return node;
  if (s.done) {
    return node.status === "streaming"
      ? { ...node, content: s.content, status: s.done.status, error: s.done.error }
      : node;
  }
  return { ...node, content: s.content };
}

/** Choisit le modèle effectif : sélection > conversation > défaut > premier disponible. */
export function pickModel(
  models: ModelEntry[],
  candidates: (string | null | undefined)[],
  privacyMode: boolean,
): string | null {
  const allowed = models.filter((m) => !privacyMode || isLocal(m));
  for (const c of candidates) if (c && allowed.some((m) => m.id === c)) return c;
  return allowed[0]?.id ?? null;
}

function appendToCache(detail: ConversationDetail | undefined, nodes: MessageNode[], leaf: string) {
  if (!detail) return detail;
  return { ...detail, messages: [...detail.messages, ...nodes], activeLeafId: leaf };
}

export function ChatView() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const activeId = useUi((s) => s.activeConversationId);
  const setActive = useUi((s) => s.setActiveConversation);
  const selectedModel = useUi((s) => s.model);
  const setModel = useUi((s) => s.setModel);
  const streams = useUi((s) => s.streams);
  const thinkingMs = useUi((s) => s.thinkingMs);
  const beginStream = useUi((s) => s.beginStream);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const contextOpen = useUi((s) => s.contextOpen);
  const toggleContext = useUi((s) => s.toggleContext);
  const setContextOpen = useUi((s) => s.setContextOpen);
  const models = useModels();
  const settings = useSettings();
  const conv = useConversation(activeId);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const privacy = settings.data?.privacyMode ?? false;
  const modelList = useMemo(() => models.data ?? [], [models.data]);
  const detail = activeId ? conv.data : undefined;

  const model = pickModel(
    modelList,
    [selectedModel, detail?.conversation.model, settings.data?.defaultModel],
    privacy,
  );
  const labelOf = useCallback(
    (id: string | null) => (id ? (modelList.find((m) => m.id === id)?.displayName ?? id) : undefined),
    [modelList],
  );

  const index = useMemo(() => buildIndex(detail?.messages ?? []), [detail?.messages]);
  const path = useMemo(() => {
    const leaf =
      detail?.activeLeafId && index.byId.has(detail.activeLeafId) ? detail.activeLeafId : defaultLeaf(index);
    return leaf ? pathTo(index, leaf).map((n) => merge(n, streams[n.id])) : [];
  }, [detail?.activeLeafId, index, streams]);

  const modelEntry = modelList.find((m) => m.id === model);
  const usage = useContextUsage(path, modelEntry);

  const streamingNode = path.find((n) => n.status === "streaming");
  const busy = streamingNode !== undefined;

  // Auto-scroll : suit le flux sauf si l'utilisateur a remonté.
  const onScroll = () => {
    const el = scroller.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [path]);
  useEffect(() => {
    stick.current = true;
    setError(null);
  }, [activeId]);

  const stop = useCallback(() => {
    if (streamingNode) void api.stopGeneration(streamingNode.id);
  }, [streamingNode]);

  // Échap = stop pendant la génération.
  useEffect(() => {
    if (!busy) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("[role=dialog]")) stop();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, stop]);

  const send = async (text: string, parentId?: string | null) => {
    if (!model) return;
    setError(null);
    stick.current = true;
    try {
      let convId = activeId;
      if (!convId) {
        const created = await api.createConversation(model);
        convId = created.id;
        qc.setQueryData<ConversationDetail>(keys.conversation(convId), {
          conversation: created,
          messages: [],
          activeLeafId: null,
        });
        setActive(convId);
      }
      const parent = parentId !== undefined ? parentId : (path[path.length - 1]?.id ?? null);
      const res = await api.sendMessage({ conversationId: convId, parentId: parent, text, model });
      beginStream(res.assistantMessage.id, convId);
      qc.setQueryData<ConversationDetail>(keys.conversation(convId), (d) =>
        appendToCache(d, [res.userMessage, res.assistantMessage], res.assistantMessage.id),
      );
      void qc.invalidateQueries({ queryKey: keys.allConversations });
    } catch (e) {
      setError(toAppError(e).message);
    }
  };

  const regenerate = async (assistant: MessageNode) => {
    if (!activeId || !model || !assistant.parentId) return;
    setError(null);
    try {
      const res = await api.regenerate({ conversationId: activeId, userMessageId: assistant.parentId, model });
      beginStream(res.assistantMessage.id, activeId);
      qc.setQueryData<ConversationDetail>(keys.conversation(activeId), (d) =>
        appendToCache(d, [res.assistantMessage], res.assistantMessage.id),
      );
    } catch (e) {
      setError(toAppError(e).message);
    }
  };

  const switchTo = async (id: string, delta: number) => {
    if (!activeId) return;
    const leaf = switchSibling(index, id, delta);
    if (!leaf) return;
    qc.setQueryData<ConversationDetail>(keys.conversation(activeId), (d) => (d ? { ...d, activeLeafId: leaf } : d));
    try {
      await api.setActiveLeaf(activeId, leaf);
    } catch (e) {
      setError(toAppError(e).message);
      void qc.invalidateQueries({ queryKey: keys.conversation(activeId) });
    }
  };

  const noModels = models.isSuccess && modelList.length === 0;
  const title = detail?.conversation.title ?? t("chat.new");

  const picker = (
    <ModelPicker models={modelList} value={model} onChange={setModel} privacyMode={privacy} />
  );

  let prevAssistantModel: string | null = null;

  return (
    <div className="flex min-w-0 flex-1">
    <main className="flex min-w-0 flex-1 flex-col bg-bg">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        <Button size="icon" variant="ghost" onClick={toggleSidebar} aria-label={t("chat.toggleSidebar")}>
          <PanelLeft />
        </Button>
        <h1 className="min-w-0 truncate text-[0.92rem] font-medium">{title}</h1>
        {model ? <span className="truncate font-mono text-[0.75rem] text-faint">{model}</span> : null}
        <div className="flex-1" />
        {privacy ? (
          <span
            className="flex items-center gap-1 rounded-full border border-ok/40 bg-ok/10 px-2 py-0.5 text-[0.75rem] text-ok"
            title={t("privacy.badgeHint")}
          >
            <ShieldCheck className="size-3.5" /> {t("privacy.badge")}
          </span>
        ) : null}
        {noModels ? null : (
          <Button
            size="sm"
            variant="ghost"
            onClick={toggleContext}
            aria-pressed={contextOpen}
            aria-label={t("chat.context")}
            title={t("chat.context")}
            className={cn("tabular-nums", contextOpen && "bg-hover text-fg")}
          >
            <ContextRing ratio={usage.max > 0 ? usage.used / usage.max : 0} />
            <span className="text-[0.78rem]">{formatPercent(usage.used, usage.max, i18n.language || "fr")}</span>
          </Button>
        )}
      </header>

      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
        {noModels ? (
          <Onboarding />
        ) : path.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
            <Logo size={30} />
            <p className="text-[1.05rem] font-medium">{t("chat.emptyTitle")}</p>
            <p className="max-w-md text-[0.85rem] text-muted">{t("chat.emptyText")}</p>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-5 py-6">
            {path.map((n) => {
              const changed =
                n.role === "assistant" && prevAssistantModel !== null && n.model !== null && n.model !== prevAssistantModel;
              if (n.role === "assistant" && n.model) prevAssistantModel = n.model;
              return (
                <MessageItem
                  key={n.id}
                  node={n}
                  streaming={n.status === "streaming"}
                  sibling={siblingPosition(index, n.id)}
                  thinkingMs={thinkingMs[n.id]}
                  modelLabel={n.role === "assistant" ? labelOf(n.model) : undefined}
                  modelChanged={changed}
                  busy={busy}
                  onPrev={() => void switchTo(n.id, -1)}
                  onNext={() => void switchTo(n.id, 1)}
                  onRegenerate={n.role === "assistant" ? () => void regenerate(n) : undefined}
                  onEdit={n.role === "user" ? (text) => void send(text, n.parentId) : undefined}
                />
              );
            })}
          </div>
        )}
      </div>

      {noModels ? null : (
        <div className="mx-auto w-full max-w-3xl shrink-0 px-5 pb-4">
          {error ? (
            <p role="alert" className="mb-2 rounded-[var(--radius)] border border-danger/40 bg-danger/10 px-3 py-1.5 text-[0.84rem] text-danger">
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
          />
        </div>
      )}
    </main>
    <ContextPanel open={contextOpen && !noModels} onClose={() => setContextOpen(false)} usage={usage} model={modelEntry} />
    </div>
  );
}
