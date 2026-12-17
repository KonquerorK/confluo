/**
 * État UI (Zustand). Les données persistées passent par TanStack Query ;
 * ici : sélection courante, dialogues, et contenu des réponses en cours de
 * streaming (mis à jour une fois par frame via `DeltaBuffer`).
 */
import { create } from "zustand";
import type { ApiError, ContentBlock, MessageStatus } from "./contract";
import { applyOps, type ContentOp } from "./streaming";

export interface StreamState {
  conversationId: string;
  content: ContentBlock[];
  startedAt: number;
  /** Fin de la phase de réflexion (premier contenu non-thinking reçu). */
  thinkingEndedAt: number | null;
  /** Renseigné à la réception de `chat:done`. */
  done: { status: Exclude<MessageStatus, "streaming">; error: ApiError | null } | null;
}

export type SettingsTab =
  | "general"
  | "providers"
  | "models"
  | "mcp"
  | "voice"
  | "appearance"
  | "server"
  | "integrations"
  | "privacy";

interface UiState {
  activeConversationId: string | null;
  /** Mode de travail : chat classique ou agent Code (fichiers + commandes). */
  mode: "chat" | "code";
  /** Modèle sélectionné dans le composer (`source/modèle`). */
  model: string | null;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  paletteOpen: boolean;
  sidebarOpen: boolean;
  /** Panneau « Contexte » (droite). */
  contextOpen: boolean;
  streams: Record<string, StreamState>;
  /** Durées de réflexion mémorisées (ms) par message, pour l'affichage. */
  thinkingMs: Record<string, number>;

  setActiveConversation: (id: string | null) => void;
  setMode: (mode: "chat" | "code") => void;
  setModel: (model: string | null) => void;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
  setSettingsTab: (tab: SettingsTab) => void;
  setPaletteOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  toggleContext: () => void;
  setContextOpen: (open: boolean) => void;

  beginStream: (messageId: string, conversationId: string) => void;
  applyBatch: (batch: Map<string, ContentOp[]>, conversationOf: (id: string) => string | undefined) => void;
  markDone: (messageId: string, done: NonNullable<StreamState["done"]>) => void;
  dropStream: (messageId: string) => void;
}

function newStream(conversationId: string): StreamState {
  return { conversationId, content: [], startedAt: Date.now(), thinkingEndedAt: null, done: null };
}

export const useUi = create<UiState>()((set) => ({
  activeConversationId: null,
  mode: "chat",
  model: null,
  settingsOpen: false,
  settingsTab: "general",
  paletteOpen: false,
  sidebarOpen: true,
  contextOpen: false,
  streams: {},
  thinkingMs: {},

  setActiveConversation: (id) => set({ activeConversationId: id }),
  setMode: (mode) => set({ mode }),
  setModel: (model) => set({ model }),
  openSettings: (tab) => set((s) => ({ settingsOpen: true, settingsTab: tab ?? s.settingsTab })),
  closeSettings: () => set({ settingsOpen: false }),
  setSettingsTab: (tab) => set({ settingsTab: tab }),
  setPaletteOpen: (open) => set({ paletteOpen: open }),
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  toggleContext: () => set((s) => ({ contextOpen: !s.contextOpen })),
  setContextOpen: (open) => set({ contextOpen: open }),

  beginStream: (messageId, conversationId) =>
    set((s) =>
      s.streams[messageId] ? s : { streams: { ...s.streams, [messageId]: newStream(conversationId) } },
    ),

  applyBatch: (batch, conversationOf) =>
    set((s) => {
      const streams = { ...s.streams };
      let thinkingMs = s.thinkingMs;
      for (const [id, ops] of batch) {
        const prev = streams[id] ?? newStream(conversationOf(id) ?? "");
        const content = applyOps(prev.content, ops);
        let thinkingEndedAt = prev.thinkingEndedAt;
        const hadThinking = content.some((b) => b.type === "thinking");
        if (thinkingEndedAt === null && hadThinking && ops.some((o) => o.kind !== "thinking")) {
          thinkingEndedAt = Date.now();
          thinkingMs = { ...thinkingMs, [id]: thinkingEndedAt - prev.startedAt };
        }
        streams[id] = { ...prev, content, thinkingEndedAt };
      }
      return { streams, thinkingMs };
    }),

  markDone: (messageId, done) =>
    set((s) => {
      const prev = s.streams[messageId];
      if (!prev) return s;
      const thinkingMs =
        prev.thinkingEndedAt === null && prev.content.some((b) => b.type === "thinking")
          ? { ...s.thinkingMs, [messageId]: Date.now() - prev.startedAt }
          : s.thinkingMs;
      return { streams: { ...s.streams, [messageId]: { ...prev, done } }, thinkingMs };
    }),

  dropStream: (messageId) =>
    set((s) => {
      if (!s.streams[messageId]) return s;
      const streams = { ...s.streams };
      delete streams[messageId];
      return { streams };
    }),
}));
