/**
 * Couche IPC typée. Dans Tauri : `invoke` / `listen`. Hors Tauri (navigateur,
 * tests) : backend simulé en mémoire (`mock.ts`).
 */
import type { ApiError, Commands, Events } from "./contract";
import { mockCall, mockListen } from "./mock";

export type CommandName = keyof Commands;
export type Args<K extends CommandName> = Commands[K][0];
export type Result<K extends CommandName> = Commands[K][1];

/** Erreur applicative portant un code stable et un message lisible. */
export class AppError extends Error implements ApiError {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "AppError";
    this.code = code;
  }
}

export function toAppError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  if (e && typeof e === "object") {
    const o = e as Partial<ApiError>;
    if (typeof o.message === "string") return new AppError(o.code ?? "internal", o.message);
  }
  if (typeof e === "string") return new AppError("internal", e);
  return new AppError("internal", String(e));
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function call<K extends CommandName>(cmd: K, args: Args<K>): Promise<Result<K>> {
  try {
    if (isTauri()) {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<Result<K>>(cmd, args as Record<string, unknown>);
    }
    return await mockCall(cmd, args);
  } catch (e) {
    throw toAppError(e);
  }
}

/** Abonnement typé à un événement backend ; renvoie la fonction de désabonnement. */
export async function on<E extends keyof Events>(
  event: E,
  handler: (payload: Events[E]) => void,
): Promise<() => void> {
  if (isTauri()) {
    const { listen } = await import("@tauri-apps/api/event");
    return listen<Events[E]>(event, (e) => handler(e.payload));
  }
  return mockListen(event, handler);
}

const none = {} as Record<string, never>;

/** Raccourcis typés. */
export const api = {
  listModels: () => call("list_models", none),
  listProviders: () => call("list_providers", none),
  saveProvider: (a: Args<"save_provider">) => call("save_provider", a),
  deleteProvider: (id: string) => call("delete_provider", { id }),
  testProvider: (id: string) => call("test_provider", { id }),
  listConversations: (query?: string | null) => call("list_conversations", { query: query ?? null }),
  getConversation: (id: string) => call("get_conversation", { id }),
  createConversation: (model?: string | null) => call("create_conversation", { model: model ?? null }),
  renameConversation: (id: string, title: string) => call("rename_conversation", { id, title }),
  setPinned: (id: string, pinned: boolean) => call("set_conversation_pinned", { id, pinned }),
  deleteConversation: (id: string) => call("delete_conversation", { id }),
  exportConversation: (id: string, format: "markdown" | "json") =>
    call("export_conversation", { id, format }),
  setActiveLeaf: (conversationId: string, leafId: string) =>
    call("set_active_leaf", { conversationId, leafId }),
  sendMessage: (a: Args<"send_message">) => call("send_message", a),
  regenerate: (a: Args<"regenerate">) => call("regenerate", a),
  stopGeneration: (messageId: string) => call("stop_generation", { messageId }),
  getSettings: () => call("get_settings", none),
  saveSettings: (settings: Args<"save_settings">["settings"]) => call("save_settings", { settings }),
  serverStatus: () => call("server_status", none),
  regenerateServerToken: () => call("regenerate_server_token", none),
  listIntegrations: () => call("list_integrations", none),
  listRequests: (limit?: number | null) => call("list_requests", { limit: limit ?? null }),
  clearRequests: () => call("clear_requests", none),
  configureIntegration: (id: string) => call("configure_integration", { id }),
  testIntegration: (id: string) => call("test_integration", { id }),
  testOpenAiEndpoint: (baseUrl: string, apiKey?: string | null) =>
    call("test_openai_endpoint", { baseUrl, apiKey: apiKey ?? null }),
  rovodevStatus: () => call("rovodev_status", none),
  configureRovodevMcp: (command?: string) => call("configure_rovodev_mcp", { command: command ?? null }),
  importCatalog: (id: string) => call("import_catalog", { id }),
  hfSearch: (query: string) => call("hf_search", { query }),
  hfFiles: (repo: string) => call("hf_files", { repo }),
  pullModel: (name: string, providerId?: string | null) =>
    call("pull_model", { name, providerId: providerId ?? null }),
  cancelPull: (pullId: string) => call("cancel_pull", { pullId }),
  readFontFile: (path: string) => call("read_font_file", { path }),
  hubSearch: (source: Args<"hub_search">["source"], query: string) => call("hub_search", { source, query }),
  hubFiles: (source: Args<"hub_files">["source"], repo: string) => call("hub_files", { source, repo }),
  ollamaInstalled: (providerId?: string | null) => call("ollama_installed", { providerId: providerId ?? null }),
  lmstudioScan: () => call("lmstudio_scan", none),
  hubDownloads: () => call("hub_downloads", none),
  hubDownload: (a: Args<"hub_download">) => call("hub_download", a),
  hubDownloadPause: (id: string) => call("hub_download_pause", { id }),
  hubDownloadResume: (id: string) => call("hub_download_resume", { id }),
  hubDownloadCancel: (id: string) => call("hub_download_cancel", { id }),
  hubDownloadRemove: (id: string) => call("hub_download_remove", { id }),
  listImportableSessions: () => call("list_importable_sessions", none),
  importSession: (source: Args<"import_session">["source"], id: string) =>
    call("import_session", { source, id }),
  codeSend: (a: Args<"code_send">) => call("code_send", a),
  codeApprove: (
    requestId: string,
    decision: Args<"code_approve">["decision"],
    message?: string,
  ) => call("code_approve", { requestId, decision, message: message ?? null }),
  codeStop: (conversationId: string) => call("code_stop", { conversationId }),
  codeEvents: (conversationId: string, limit?: number) =>
    call("code_events", { conversationId, limit: limit ?? null }),
  codeCheckpoints: (conversationId: string) =>
    call("code_checkpoints", { conversationId }),
  codeRestore: (conversationId: string, checkpointId: string, workspace: string) =>
    call("code_restore", { conversationId, checkpointId, workspace }),
  codeContext: (workspace: string, files: string[]) =>
    call("code_context", { workspace, files }),
  codeListDir: (workspace: string, path: string) => call("code_list_dir", { workspace, path }),
  codeReadFile: (workspace: string, path: string) => call("code_read_file", { workspace, path }),
  codeReadRaw: (workspace: string, path: string) => call("code_read_raw", { workspace, path }),
  codeWriteFile: (workspace: string, path: string, content: string) =>
    call("code_write_file", { workspace, path, content }),
  terminalOpen: (id: string, workspace: string, cols?: number, rows?: number) =>
    call("terminal_open", { id, workspace, cols, rows }),
  terminalWrite: (id: string, data: string) => call("terminal_write", { id, data }),
  terminalResize: (id: string, cols: number, rows: number) =>
    call("terminal_resize", { id, cols, rows }),
  terminalClose: (id: string) => call("terminal_close", { id }),
  agentsList: () => call("agents_list", none),
  agentsSave: (definition: Args<"agents_save">["definition"]) =>
    call("agents_save", { definition }),
  agentsDelete: (id: string) => call("agents_delete", { id }),
  agentsTest: (definition: Args<"agents_test">["definition"]) =>
    call("agents_test", { definition }),
  agentsImport: (json: string) => call("agents_import", { json }),
  agentsExport: (id: string) => call("agents_export", { id }),
  agentSetSecret: (agentId: string, name: string, value: string | null) =>
    call("agent_set_secret", { agentId, name, value }),
  mcpListServers: () => call("mcp_list_servers", none),
  mcpSaveServer: (config: Args<"mcp_save_server">["config"]) => call("mcp_save_server", { config }),
  mcpDeleteServer: (name: string) => call("mcp_delete_server", { name }),
  mcpImportConfig: (configJson: string) => call("mcp_import_config", { configJson }),
  mcpRefresh: () => call("mcp_refresh", none),
  transcribeAudio: (audioBase64: string, mimeType: string) =>
    call("transcribe_audio", { audioBase64, mimeType }),
  saveDownload: (filename: string, content: string) => call("save_download", { filename, content }),
  ttsListVoices: () => call("tts_list_voices", none),
  ttsSpeak: (text: string, voice?: string | null, rate = 1) =>
    call("tts_speak", { text, voice: voice ?? null, rate }),
  ttsStop: () => call("tts_stop", none),
  localListModels: () => call("local_list_models", none),
  localImportModel: (path: string) => call("local_import_model", { path }),
  localScanModels: () => call("local_scan_models", none),
  localRemoveModel: (id: string) => call("local_remove_model", { id }),
  localLoadModel: (id: string) => call("local_load_model", { id }),
};
