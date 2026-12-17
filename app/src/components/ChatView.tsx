import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, PanelLeft, ShieldCheck, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, toAppError } from "@/lib/api";
import type { ContentBlock, ConversationDetail, MessageNode, ModelEntry, ReasoningEffort } from "@/lib/contract";
import { keys, useConversation, useModels, useSettings } from "@/lib/queries";
import { useUi, type StreamState } from "@/lib/store";
import { formatPercent } from "@/lib/context";
import { buildIndex, defaultLeaf, pathTo, siblingPosition, switchSibling } from "@/lib/tree";
import { cn } from "@/lib/utils";
import { speak, stopSpeaking } from "@/lib/voice";
import { Composer } from "./Composer";
import { ContextPanel, ContextRing, useContextUsage } from "./ContextPanel";
import { EffortPicker } from "./EffortPicker";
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
  const mainRef = useRef<HTMLElement>(null);
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [effort, setEffort] = useState<ReasoningEffort | null>(null);
  const spokenRef = useRef<Set<string>>(new Set());
  const spokenConvRef = useRef<string | null>(null);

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
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    stick.current = gap < 48;
    // Bouton « revenir en bas » au-delà d'un demi-écran.
    setAtBottom(gap < Math.max(160, el.clientHeight / 2));
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [path]);
  useEffect(() => {
    stick.current = true;
    setAtBottom(true);
    setError(null);
  }, [activeId]);
  const toBottom = () => {
    const el = scroller.current;
    if (!el) return;
    stick.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  const stop = useCallback(() => {
    if (streamingNode) void api.stopGeneration(streamingNode.id);
  }, [streamingNode]);

  const speakOn = settings.data?.voice.speakReplies ?? false;

  const toggleSpeak = async () => {
    const s = settings.data;
    if (!s) return;
    try {
      const saved = await api.saveSettings({ ...s, voice: { ...s.voice, speakReplies: !s.voice.speakReplies } });
      qc.setQueryData(keys.settings, saved);
      if (!saved.voice.speakReplies) stopSpeaking();
    } catch (e) {
      setError(toAppError(e).message);
    }
  };

  // Lecture automatique des nouvelles réponses (les messages déjà chargés ne sont pas relus).
  useEffect(() => {
    if (!speakOn || !activeId || !detail) return;
    if (spokenConvRef.current !== activeId) {
      spokenConvRef.current = activeId;
      spokenRef.current = new Set(
        path.filter((n) => n.role === "assistant" && n.status === "complete").map((n) => n.id),
      );
      return;
    }
    const voice = settings.data?.voice;
    for (const n of path) {
      if (n.role !== "assistant" || n.status !== "complete" || spokenRef.current.has(n.id)) continue;
      const st = streams[n.id];
      if (st && !st.done) continue;
      spokenRef.current.add(n.id);
      const text = n.content
        .filter((b) => b.type === "text")
        .map((b) => (b.type === "text" ? b.text : ""))
        .join("\n\n");
      if (text.trim()) {
        void speak(text, {
          voiceName: voice?.ttsVoice,
          rate: voice?.rate,
          lang: settings.data?.language === "en" ? "en-US" : "fr-FR",
        });
      }
    }
  }, [speakOn, activeId, detail, path, streams, settings.data]);

  // Échap = stop pendant la génération.
  useEffect(() => {
    if (!busy) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("[role=dialog]")) stop();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, stop]);

  const reasoning = modelEntry?.capabilities.reasoning ?? false;
  const effortArg = reasoning ? effort : null;

  const send = async (text: string, attachments: ContentBlock[] = [], parentId?: string | null) => {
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
      const res = await api.sendMessage({
        conversationId: convId,
        parentId: parent,
        text,
        attachments: attachments.length ? attachments : null,
        model,
        effort: effortArg,
      });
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
      const res = await api.regenerate({
        conversationId: activeId,
        userMessageId: assistant.parentId,
        model,
        effort: effortArg,
      });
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
    <main ref={mainRef} className="relative flex min-w-0 flex-1 flex-col bg-bg">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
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
            size="icon"
            variant="ghost"
            onClick={() => void toggleSpeak()}
            aria-pressed={speakOn}
            aria-label={t("voice.speakReplies")}
            title={speakOn ? t("voice.speakingOn") : t("voice.speakingOff")}
            className={cn(speakOn && "text-accent-text")}
          >
            {speakOn ? <Volume2 /> : <VolumeX />}
          </Button>
        )}
        {noModels ? null : (
          <Button
            size="sm"
            variant="ghost"
            onClick={toggleContext}
            aria-pressed={contextOpen}
            aria-label={t("chat.context")}
            data-tip={t("chat.context")}
            data-tip-below
            className={cn("tabular-nums", contextOpen && "bg-hover text-fg")}
          >
            <ContextRing ratio={usage.max > 0 ? usage.used / usage.max : 0} />
            <span className="text-[0.78rem]">{formatPercent(usage.used, usage.max, i18n.language || "fr")}</span>
          </Button>
        )}
      </header>

      <div className="relative min-h-0 flex-1">
      <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto">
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
                  onEdit={n.role === "user" ? (text, files) => void send(text, files, n.parentId) : undefined}
                />
              );
            })}
          </div>
        )}
      </div>
      {!atBottom && path.length > 0 ? (
        <button
          type="button"
          onClick={toBottom}
          aria-label={t("chat.toBottom")}
          title={t("chat.toBottom")}
          className="cf-enter absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-border-strong bg-surface-2/95 px-3 py-1.5 text-[0.78rem] text-muted shadow-lg backdrop-blur hover:text-fg"
        >
          <ArrowDown className="size-3.5" />
          {busy ? t("chat.toBottomLive") : t("chat.toBottom")}
        </button>
      ) : null}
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
            onSend={(text, files) => void send(text, files)}
            onStop={stop}
            streaming={busy}
            disabled={!model}
            sendOnEnter={settings.data?.sendOnEnter ?? true}
            modelSlot={picker}
            toolsSlot={reasoning ? <EffortPicker value={effort} onChange={setEffort} /> : null}
            dropTarget={mainRef}
            supportsImages={modelEntry?.capabilities.vision ?? true}
          />
        </div>
      )}
    </main>
    <ContextPanel open={contextOpen && !noModels} onClose={() => setContextOpen(false)} usage={usage} model={modelEntry} />
    </div>
  );
}
