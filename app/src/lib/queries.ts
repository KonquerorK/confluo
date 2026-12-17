/**
 * Accès aux données (TanStack Query) et branchement des événements backend.
 */
import { QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { api, on } from "./api";
import type { AppSettings } from "./contract";
import { useUi } from "./store";
import { DeltaBuffer } from "./streaming";

export const keys = {
  models: ["models"] as const,
  localModels: ["local-models"] as const,
  providers: ["providers"] as const,
  conversations: (q: string) => ["conversations", q] as const,
  allConversations: ["conversations"] as const,
  conversation: (id: string) => ["conversation", id] as const,
  settings: ["settings"] as const,
  server: ["server-status"] as const,
};

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 },
      mutations: { retry: 0 },
    },
  });
}

export const useModels = () => useQuery({ queryKey: keys.models, queryFn: api.listModels });
export const useProviders = () => useQuery({ queryKey: keys.providers, queryFn: api.listProviders });
export const useSettings = () =>
  useQuery({ queryKey: keys.settings, queryFn: api.getSettings, staleTime: Infinity });
export const useServerStatus = (enabled = true) =>
  useQuery({ queryKey: keys.server, queryFn: api.serverStatus, enabled, refetchInterval: 5000 });

export function useConversations(query: string) {
  return useQuery({
    queryKey: keys.conversations(query),
    queryFn: () => api.listConversations(query || null),
    placeholderData: (prev) => prev,
  });
}

export function useConversation(id: string | null) {
  return useQuery({
    queryKey: keys.conversation(id ?? ""),
    queryFn: () => api.getConversation(id ?? ""),
    enabled: id !== null,
  });
}

/** Enregistre les réglages avec mise à jour optimiste du cache. */
export function useSaveSettings() {
  const qc = useQueryClient();
  return async (next: AppSettings): Promise<AppSettings> => {
    const prev = qc.getQueryData<AppSettings>(keys.settings);
    qc.setQueryData(keys.settings, next);
    try {
      const saved = await api.saveSettings(next);
      qc.setQueryData(keys.settings, saved);
      return saved;
    } catch (e) {
      if (prev) qc.setQueryData(keys.settings, prev);
      throw e;
    }
  };
}

/**
 * Branche `chat:chunk` / `chat:done` / `chat:title` sur le store et le cache.
 * À monter une seule fois (App).
 */
export function useChatEvents(): void {
  const qc = useQueryClient();
  useEffect(() => {
    const owners = new Map<string, string>();
    const ui = useUi.getState;
    const buffer = new DeltaBuffer((batch) => ui().applyBatch(batch, (id) => owners.get(id)));
    const unsubs: Promise<() => void>[] = [
      on("chat:chunk", (e) => {
        if (!owners.has(e.messageId)) {
          owners.set(e.messageId, e.conversationId);
          ui().beginStream(e.messageId, e.conversationId);
        }
        buffer.push(e.messageId, e.chunk);
      }),
      on("chat:done", (e) => {
        buffer.flush();
        ui().beginStream(e.messageId, e.conversationId);
        ui().markDone(e.messageId, { status: e.status, error: e.error });
        owners.delete(e.messageId);
        void Promise.all([
          qc.invalidateQueries({ queryKey: keys.conversation(e.conversationId) }),
          qc.invalidateQueries({ queryKey: keys.allConversations }),
        ]).finally(() => ui().dropStream(e.messageId));
      }),
      on("chat:title", (e) => {
        void qc.invalidateQueries({ queryKey: keys.allConversations });
        void qc.invalidateQueries({ queryKey: keys.conversation(e.conversationId) });
      }),
    ];
    return () => {
      for (const u of unsubs) void u.then((f) => f());
    };
  }, [qc]);
}
