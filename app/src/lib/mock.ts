/**
 * Backend simulé en mémoire : implémente toutes les commandes du contrat et
 * simule le streaming (thinking_delta puis text_delta, usage, finish, puis
 * `chat:done`). Utilisé hors Tauri (dev navigateur) et dans les tests.
 */
import type {
  AgentDefinition,
  AppSettings,
  ChatChunk,
  CodeEventRecord,
  Commands,
  ConversationSummary,
  Events,
  IntegrationId,
  IntegrationInfo,
  MessageNode,
  ModelEntry,
  ProviderEntry,
  McpServerView,
  RovoStatus,
  LocalModel,
  HubDownloadView,
  HubSource,
  RequestRecord,
} from "./contract";
import { activePath } from "./tree";

type Handler<E extends keyof Events> = (p: Events[E]) => void;

export const DEFAULT_SETTINGS: AppSettings = {
  appearance: {
    theme: "dark",
    accent: "#f2622e",
    fontUi: "Inter",
    fontMono: "JetBrains Mono",
    fontSize: 14,
    density: "compact",
    palette: "graphite",
    customPalettes: [],
    animations: true,
  },
  language: "fr",
  server: { enabled: true, port: 11500, requireToken: false, corsOrigins: [], logPrompts: false },
  privacyMode: false,
  sendOnEnter: true,
  defaultModel: null,
  voice: {
    speakReplies: false,
    ttsVoice: null,
    rate: 1,
    transcribeProvider: null,
    transcribeModel: "whisper-1",
    language: null,
    transcribeSource: "local",
  },
  profileEmail: "the-konqueror@proton.me",
};

interface Conv {
  summary: ConversationSummary;
  messages: MessageNode[];
  activeLeafId: string | null;
}

interface State {
  conversations: Map<string, Conv>;
  providers: Map<string, ProviderEntry>;
  settings: AppSettings;
  hasToken: boolean;
  timers: Map<string, ReturnType<typeof setTimeout>>;
  listeners: { [E in keyof Events]: Set<Handler<E>> };
  seq: number;
  /** Délai entre deux chunks simulés (ms). 0 dans les tests. */
  delay: number;
  integrations: Map<IntegrationId, IntegrationInfo>;
  /** Téléchargements HF simulés : id → nom du modèle. */
  pulls: Map<string, string>;
  /** Téléchargements directs de hubs simulés. */
  hubDownloads: Map<string, HubDownloadView>;
  /** Serveurs MCP simulés. */
  mcp: Map<string, McpServerView>;
  /** Fournisseurs d'agents simulés (ACP / CLI). */
  agents: Map<string, AgentDefinition>;
  /** Diagnostic Rovo Dev simulé. */
  rovo: RovoStatus;
  /** Modèles locaux simulés. */
  locals: LocalModel[];
  /** Journal des requêtes simulé (onglet Diagnostics). */
  requests: RequestRecord[];
  /** Fichiers du projet simulé (volet Fichiers / éditeur). */
  files: Map<string, string>;
  /** Terminaux interactifs simulés : id → tampon de saisie en cours. */
  terminals: Map<string, { workspace: string; input: string }>;
}

function freshState(): State {
  const providers = new Map<string, ProviderEntry>();
  providers.set("ollama", {
    config: {
      id: "ollama",
      kind: "ollama",
      displayName: "Ollama",
      baseUrl: "http://127.0.0.1:11434",
      headers: {},
      enabled: true,
      local: true,
    },
    hasApiKey: false,
  });
  providers.set("demo", {
    config: {
      id: "demo",
      kind: "openai_compatible",
      displayName: "Démo (simulé)",
      baseUrl: "https://example.invalid/v1",
      headers: {},
      enabled: true,
      local: false,
    },
    hasApiKey: true,
  });
  return {
    conversations: new Map(),
    files: new Map([
      ["README.md", "# Projet de démonstration\n\nExemple de dépôt."],
      ["src/main.rs", 'fn main() {\n    println!("bonjour");\n}'],
      ["src/lib.ts", "export const demo = true;"],
    ]),
    terminals: new Map(),
    providers,
    settings: structuredClone(DEFAULT_SETTINGS),
    hasToken: false,
    timers: new Map(),
    listeners: {
      "chat:chunk": new Set(),
      "chat:done": new Set(),
      "chat:title": new Set(),
      "pull:progress": new Set(),
      "pull:done": new Set(),
      "code:approval": new Set(),
      "code:event": new Set(),
      "engine:progress": new Set(),
      "hub:progress": new Set(),
      "terminal:data": new Set(),
      "terminal:exit": new Set(),
    },
    agents: new Map([
      [
        "rovodev",
        {
          id: "rovodev",
          kind: "acp",
          label: "Rovo Dev (démo)",
          description: "Agent ACP de démonstration",
          command: "acli",
          args: ["rovodev", "acp"],
          env: {},
          auth: null,
          output: "text",
          timeoutSecs: null,
        },
      ],
    ]),
    seq: 0,
    delay: 18,
    pulls: new Map(),
    hubDownloads: new Map(),
    mcp: new Map(),
    locals: [],
    rovo: {
      acliPath: "C:\\src\\rovo\\acli.exe",
      acliFound: true,
      account: "demo@example.test",
      configPath: "C:\\Users\\demo\\.rovodev\\config.yml",
      mcpPath: "C:\\Users\\demo\\.rovodev\\mcp.json",
      mcpConfigured: false,
      quotaIssue: null,
      lastError: null,
    },
    integrations: new Map<IntegrationId, IntegrationInfo>([
      ["free-pi", { id: "free-pi", configPath: "~/.free-pi/agent/models.json", detected: true, configured: false }],
      ["pi", { id: "pi", configPath: "~/.pi/agent/models.json", detected: false, configured: false }],
    ]),
    requests: [
      {
        id: "req_1",
        ts: new Date(Date.now() - 180_000).toISOString(),
        source: "demo",
        model: "confluo-demo",
        inputTokens: 412,
        outputTokens: 268,
        latencyMs: 1240,
        status: "ok",
        errorRedacted: null,
        client: "chat",
      },
      {
        id: "req_2",
        ts: new Date(Date.now() - 60_000).toISOString(),
        source: "demo",
        model: "confluo-demo",
        inputTokens: 120,
        outputTokens: null,
        latencyMs: 320,
        status: "error",
        errorRedacted: "auth: 401 clé refusée (clé masquée) sur api.exemple.test",
        client: "gateway",
      },
    ],
  };
}

let state = freshState();

/** Réinitialise le mock (tests). */
export function resetMock(opts: { delay?: number } = {}): void {
  for (const t of state.timers.values()) clearTimeout(t);
  state = freshState();
  if (opts.delay !== undefined) state.delay = opts.delay;
}

function now(): string {
  // Horodatage strictement croissant pour un ordre déterministe.
  const t = Date.now() + state.seq;
  return new Date(t).toISOString();
}

function newId(prefix: string): string {
  state.seq += 1;
  return `${prefix}_${state.seq.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function emit<E extends keyof Events>(event: E, payload: Events[E]): void {
  for (const h of state.listeners[event] as Set<Handler<E>>) h(payload);
}

export function mockListen<E extends keyof Events>(event: E, handler: Handler<E>): () => void {
  const set = state.listeners[event] as Set<Handler<E>>;
  set.add(handler);
  return () => set.delete(handler);
}

/** Émet un événement simulé (tests d'interface). */
export function mockEmit<E extends keyof Events>(event: E, payload: Events[E]): void {
  emit(event, payload);
}

function notFound(what: string): never {
  throw { code: "not_found", message: `${what} introuvable` };
}

function conv(id: string): Conv {
  return state.conversations.get(id) ?? notFound("Conversation");
}

const MODELS: Record<string, ModelEntry[]> = {
  demo: [
    {
      id: "demo/echo-large",
      source: "demo",
      model: "echo-large",
      displayName: "Echo Large",
      kind: "cloud",
      capabilities: { vision: true, tools: true, jsonMode: true, reasoning: true, maxContext: 200000 },
    },
    {
      id: "demo/echo-mini",
      source: "demo",
      model: "echo-mini",
      displayName: "Echo Mini",
      kind: "cloud",
      capabilities: { vision: false, tools: true, jsonMode: true, reasoning: false, maxContext: 128000 },
    },
  ],
  ollama: [
    {
      id: "ollama/llama3.2:3b",
      source: "ollama",
      model: "llama3.2:3b",
      displayName: "llama3.2:3b",
      kind: "local_server",
      capabilities: { vision: false, tools: true, jsonMode: true, reasoning: false, maxContext: 131072 },
    },
  ],
};

function reply(text: string): { thinking: string; answer: string } {
  const q = text.trim().slice(0, 120);
  return {
    thinking: `L'utilisateur demande : « ${q} ». Je structure une réponse courte avec un exemple de code et une formule.`,
    answer: [
      `Réponse simulée à : **${q}**`,
      "",
      "| Élément | Valeur |",
      "|---|---|",
      "| Backend | simulé (navigateur) |",
      "| Streaming | oui |",
      "",
      "```ts title=\"somme.ts\"",
      "/** Additionne deux nombres. */",
      "export const somme = (a: number, b: number): number => a + b;",
      "",
      "console.log(somme(2, 3)); // 5",
      "```",
      "",
      "Et une formule : $e^{i\\pi} + 1 = 0$.",
    ].join("\n"),
  };
}

/** Découpe en morceaux de 1 à 4 mots pour imiter des tokens. */
function tokens(s: string): string[] {
  const parts = s.match(/\S+\s*|\s+/g) ?? [];
  const out: string[] = [];
  for (let i = 0; i < parts.length; i += 3) out.push(parts.slice(i, i + 3).join(""));
  return out;
}

function startStream(c: Conv, assistant: MessageNode, prompt: string): void {
  const { thinking, answer } = reply(prompt);
  const chunks: ChatChunk[] = [
    ...tokens(thinking).map((t): ChatChunk => ({ type: "thinking_delta", text: t })),
    ...tokens(answer).map((t): ChatChunk => ({ type: "text_delta", text: t })),
  ];
  let i = 0;
  let text = "";
  let think = "";
  const step = (): void => {
    const node = c.messages.find((m) => m.id === assistant.id);
    if (!node || node.status !== "streaming") return;
    const chunk = chunks[i];
    if (chunk) {
      i += 1;
      if (chunk.type === "text_delta") text += chunk.text;
      if (chunk.type === "thinking_delta") think += chunk.text;
      node.content = [
        ...(think ? [{ type: "thinking" as const, text: think }] : []),
        ...(text ? [{ type: "text" as const, text }] : []),
      ];
      emit("chat:chunk", { conversationId: c.summary.id, messageId: node.id, chunk });
      state.timers.set(node.id, setTimeout(step, state.delay));
      return;
    }
    const usage = { input_tokens: Math.ceil(prompt.length / 4), output_tokens: chunks.length };
    emit("chat:chunk", { conversationId: c.summary.id, messageId: node.id, chunk: { type: "usage", usage } });
    emit("chat:chunk", {
      conversationId: c.summary.id,
      messageId: node.id,
      chunk: { type: "finish", reason: "stop" },
    });
    node.status = "complete";
    node.usage = usage;
    state.timers.delete(node.id);
    emit("chat:done", {
      conversationId: c.summary.id,
      messageId: node.id,
      status: "complete",
      error: null,
      usage,
      model: node.model ?? "",
    });
    if (c.summary.tags.includes("code")) {
      emit("code:event", { kind: "finished", conversationId: c.summary.id, reason: "done" });
    }
  };
  state.timers.set(assistant.id, setTimeout(step, state.delay));
}

function assertModel(model: string): void {
  const [source] = model.split("/");
  const p = source ? state.providers.get(source) : undefined;
  if (!p || !p.config.enabled) {
    throw { code: "model_not_found", message: `Modèle inconnu : ${model}` };
  }
}

function touch(c: Conv): void {
  c.summary.updatedAt = now();
}

function exportMarkdown(c: Conv): string {
  const lines = [`# ${c.summary.title}`, ""];
  for (const m of activePath(c.messages, c.activeLeafId)) {
    lines.push(`## ${m.role === "user" ? "Utilisateur" : "Assistant"}`, "");
    for (const b of m.content) if (b.type === "text") lines.push(b.text, "");
  }
  return lines.join("\n");
}

type Impl = { [K in keyof Commands]: (args: Commands[K][0]) => Commands[K][1] };

const impl: Impl = {
  list_models: () =>
    [...state.providers.values()]
      .filter((p) => p.config.enabled)
      .flatMap((p) => {
        const dynamic = MODELS[p.config.id] ?? [];
        const extra = (p.config.models ?? [])
          .filter((m) => !dynamic.some((d) => d.model === m.id))
          .map(
            (m): ModelEntry => ({
              id: `${p.config.id}/${m.id}`,
              source: p.config.id,
              model: m.id,
              displayName: m.displayName || m.id,
              kind: p.config.local ? "local_server" : "cloud",
              capabilities: { vision: false, tools: false, jsonMode: false, reasoning: false },
            }),
          );
        return [...dynamic, ...extra];
      }),
  list_providers: () => [...state.providers.values()].map((p) => structuredClone(p)),
  save_provider: ({ config, apiKey }) => {
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(config.id)) {
      throw { code: "invalid_request", message: "Identifiant de provider invalide" };
    }
    const prev = state.providers.get(config.id);
    const hasApiKey = apiKey === "" ? false : apiKey ? true : (prev?.hasApiKey ?? false);
    const entry: ProviderEntry = { config: structuredClone(config), hasApiKey };
    state.providers.set(config.id, entry);
    return structuredClone(entry);
  },
  delete_provider: ({ id }) => {
    state.providers.delete(id);
    return null;
  },
  test_provider: ({ id }) => {
    const p = state.providers.get(id);
    if (!p) notFound("Provider");
    if (id === "ollama") {
      return { ok: false, error: { code: "network", message: "Ollama ne répond pas (simulé)" } };
    }
    const list = MODELS[id] ?? [];
    return { ok: true, modelCount: list.length, models: list.slice(0, 50).map((m) => m.id) };
  },
  list_conversations: ({ query }) => {
    const q = query?.trim().toLowerCase();
    return [...state.conversations.values()]
      .filter(
        (c) =>
          !q ||
          c.summary.title.toLowerCase().includes(q) ||
          c.messages.some((m) =>
            m.content.some((b) => b.type === "text" && b.text.toLowerCase().includes(q)),
          ),
      )
      .map((c) => structuredClone(c.summary))
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  },
  get_conversation: ({ id }) => {
    const c = conv(id);
    return structuredClone({
      conversation: c.summary,
      messages: c.messages,
      activeLeafId: c.activeLeafId,
    });
  },
  create_conversation: ({ model }) => {
    const t = now();
    const summary: ConversationSummary = {
      id: newId("conv"),
      title: "Nouvelle conversation",
      model: model ?? null,
      pinned: false,
      tags: [],
      createdAt: t,
      updatedAt: t,
    };
    state.conversations.set(summary.id, { summary, messages: [], activeLeafId: null });
    return structuredClone(summary);
  },
  rename_conversation: ({ id, title }) => {
    const c = conv(id);
    c.summary.title = title.trim() || c.summary.title;
    touch(c);
    return null;
  },
  set_conversation_pinned: ({ id, pinned }) => {
    conv(id).summary.pinned = pinned;
    return null;
  },
  delete_conversation: ({ id }) => {
    const c = state.conversations.get(id);
    for (const m of c?.messages ?? []) {
      const t = state.timers.get(m.id);
      if (t) clearTimeout(t);
    }
    state.conversations.delete(id);
    return null;
  },
  export_conversation: ({ id, format }) => {
    const c = conv(id);
    return format === "json"
      ? JSON.stringify({ conversation: c.summary, messages: c.messages }, null, 2)
      : exportMarkdown(c);
  },
  set_active_leaf: ({ conversationId, leafId }) => {
    const c = conv(conversationId);
    if (!c.messages.some((m) => m.id === leafId)) notFound("Message");
    c.activeLeafId = leafId;
    return null;
  },
  send_message: ({ conversationId, parentId, text, attachments, model }) => {
    const c = conv(conversationId);
    assertModel(model);
    const files = attachments ?? [];
    if (!text.trim() && !files.length) throw { code: "invalid", message: "message vide" };
    const first = c.messages.length === 0;
    const user: MessageNode = {
      id: newId("msg"),
      parentId,
      role: "user",
      content: [...files, ...(text.trim() ? [{ type: "text" as const, text }] : [])],
      model: null,
      status: "complete",
      error: null,
      usage: null,
      createdAt: now(),
    };
    const assistant: MessageNode = {
      id: newId("msg"),
      parentId: user.id,
      role: "assistant",
      content: [],
      model,
      status: "streaming",
      error: null,
      usage: null,
      createdAt: now(),
    };
    c.messages.push(user, assistant);
    c.activeLeafId = assistant.id;
    c.summary.model = model;
    touch(c);
    startStream(c, assistant, text);
    if (first) {
      const title = text.replace(/\s+/g, " ").trim().slice(0, 48) || "Nouvelle conversation";
      c.summary.title = title;
      setTimeout(() => emit("chat:title", { conversationId, title }), 0);
    }
    return structuredClone({ userMessage: user, assistantMessage: assistant });
  },
  regenerate: ({ conversationId, userMessageId, model }) => {
    const c = conv(conversationId);
    assertModel(model);
    const user = c.messages.find((m) => m.id === userMessageId && m.role === "user");
    if (!user) notFound("Message utilisateur");
    const assistant: MessageNode = {
      id: newId("msg"),
      parentId: user.id,
      role: "assistant",
      content: [],
      model,
      status: "streaming",
      error: null,
      usage: null,
      createdAt: now(),
    };
    c.messages.push(assistant);
    c.activeLeafId = assistant.id;
    touch(c);
    const prompt = user.content.find((b) => b.type === "text");
    startStream(c, assistant, prompt?.type === "text" ? prompt.text : "");
    return structuredClone({ assistantMessage: assistant });
  },
  stop_generation: ({ messageId }) => {
    const t = state.timers.get(messageId);
    if (t) clearTimeout(t);
    state.timers.delete(messageId);
    for (const c of state.conversations.values()) {
      const m = c.messages.find((x) => x.id === messageId);
      if (m && m.status === "streaming") {
        m.status = "cancelled";
        emit("chat:done", {
          conversationId: c.summary.id,
          messageId,
          status: "cancelled",
          error: null,
          usage: null,
          model: m.model ?? "",
        });
      }
    }
    return null;
  },
  get_settings: () => structuredClone(state.settings),
  save_settings: ({ settings }) => {
    if (!/^#[0-9a-fA-F]{6}$/.test(settings.appearance.accent)) {
      throw { code: "invalid_request", message: "Couleur d'accent invalide" };
    }
    const custom = settings.appearance.customPalettes ?? [];
    if (custom.length > 24) {
      throw { code: "invalid_request", message: "Trop de palettes personnalisées" };
    }
    for (const p of custom) {
      if (
        !p.id.startsWith("custom-") ||
        !p.name.trim() ||
        p.colors.length < 1 ||
        p.colors.length > 3 ||
        p.colors.some((c) => !/^#[0-9a-fA-F]{6}$/.test(c))
      ) {
        throw { code: "invalid_request", message: "Palette personnalisée invalide" };
      }
    }
    if (settings.server.port < 1024) {
      throw { code: "invalid_request", message: "Le port du serveur doit être ≥ 1024" };
    }
    state.settings = structuredClone(settings);
    return structuredClone(state.settings);
  },
  server_status: () => ({
    running: state.settings.server.enabled,
    url: state.settings.server.enabled ? `http://127.0.0.1:${state.settings.server.port}/v1` : null,
    port: state.settings.server.port,
    requireToken: state.settings.server.requireToken,
    hasToken: state.hasToken,
    error: null,
  }),
  regenerate_server_token: () => {
    state.hasToken = true;
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    return "cfl_" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  },
  list_integrations: () => [...state.integrations.values()].map((i) => ({ ...i })),
  list_requests: ({ limit }) =>
    [...state.requests]
      .sort((a, b) => b.ts.localeCompare(a.ts))
      .slice(0, limit ?? 50)
      .map((r) => ({ ...r })),
  clear_requests: () => {
    state.requests = [];
    return null;
  },
  rovodev_status: () => structuredClone(state.rovo),
  configure_rovodev_mcp: ({ command }) => {
    const cmd = command?.trim() || "confluo";
    if (cmd.length > 1024) throw { code: "invalid_request", message: "commande MCP invalide" };
    state.rovo.mcpConfigured = true;
    return structuredClone(state.rovo);
  },
  configure_integration: ({ id }) => {
    const info = state.integrations.get(id as IntegrationId) ?? notFound(`intégration ${id}`);
    info.detected = true;
    info.configured = true;
    return { ...info };
  },
  import_catalog: ({ id }) => {
    if (id !== "free-pi") notFound(`catalogue ${id}`);
    return [
      { id: "particle", displayName: "Particle-1 · free" },
      { id: "deepseek-v4.1-flash", displayName: "DeepSeek V4.1 Flash · free" },
      { id: "glm-5.3-flash", displayName: "GLM 5.3 Flash · free" },
    ];
  },
  hf_search: ({ query }) => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const repos = [
      { id: "bartowski/Llama-3.2-3B-Instruct-GGUF", downloads: 120000, likes: 840, updated: null },
      { id: "unsloth/Qwen3-8B-GGUF", downloads: 98000, likes: 610, updated: null },
      { id: "bartowski/gemma-3-4b-it-GGUF", downloads: 55000, likes: 300, updated: null },
    ];
    if (q.includes("/")) return [{ id: query.trim(), downloads: 0, likes: 0, updated: null }];
    return repos.filter((r) => r.id.toLowerCase().includes(q));
  },
  hf_files: () => [
    { path: "m-Q4_K_M.gguf", size: 2_500_000_000, quant: "Q4_K_M", ollamaName: "hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M" },
    { path: "m-Q8_0.gguf", size: 4_100_000_000, quant: "Q8_0", ollamaName: "hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF:Q8_0" },
  ],
  pull_model: ({ name }) => {
    const id = newId("pull");
    state.pulls.set(id, name);
    const steps = [0, 0.25, 0.55, 0.8, 1];
    void (async () => {
      for (const f of steps) {
        await new Promise((r) => setTimeout(r, Math.max(4, state.delay * 4)));
        if (!state.pulls.has(id)) return;
        emit("pull:progress", {
          pullId: id,
          status: f < 1 ? "pulling manifest" : "success",
          total: 1_000_000,
          completed: Math.round(f * 1_000_000),
        });
      }
      if (!state.pulls.delete(id)) return;
      emit("pull:done", { pullId: id, name, error: null });
    })();
    return id;
  },
  cancel_pull: ({ pullId }) => {
    const name = state.pulls.get(pullId);
    if (name !== undefined) {
      state.pulls.delete(pullId);
      emit("pull:done", {
        pullId,
        name,
        error: { code: "cancelled", message: "Téléchargement annulé" },
      });
    }
    return null;
  },
  hub_search: ({ source, query }) => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    if (q.includes("/")) return [{ id: query.trim(), downloads: 0, likes: 0, updated: null }];
    const repos =
      source === "modelscope"
        ? [
            { id: "Qwen/Qwen2.5-7B-Instruct-GGUF", downloads: 88000, likes: 520, updated: null },
            { id: "unsloth/Qwen3-8B-GGUF", downloads: 41000, likes: 260, updated: null },
          ]
        : [
            { id: "bartowski/Llama-3.2-3B-Instruct-GGUF", downloads: 120000, likes: 840, updated: null },
            { id: "unsloth/Qwen3-8B-GGUF", downloads: 98000, likes: 610, updated: null },
          ];
    return repos.filter((r) => r.id.toLowerCase().includes(q));
  },
  hub_files: ({ repo }) => [
    {
      path: "model-Q4_K_M.gguf",
      size: 2_500_000_000,
      quant: "Q4_K_M",
      ollamaName: `hf.co/${repo}:Q4_K_M`,
      parts: ["model-Q4_K_M.gguf"],
    },
    {
      path: "model-Q8_0-00001-of-00002.gguf",
      size: 4_100_000_000,
      quant: "Q8_0",
      ollamaName: `hf.co/${repo}:Q8_0`,
      parts: ["model-Q8_0-00001-of-00002.gguf", "model-Q8_0-00002-of-00002.gguf"],
    },
  ],
  ollama_installed: () => [
    {
      name: "llama3.2:3b",
      size: 2_019_393_189,
      modifiedAt: "2026-01-01T00:00:00Z",
      family: "llama",
      parameterSize: "3.2B",
      quantization: "Q4_K_M",
    },
    {
      name: "qwen3:8b",
      size: 5_200_000_000,
      modifiedAt: "2026-01-02T00:00:00Z",
      family: "qwen3",
      parameterSize: "8B",
      quantization: "Q4_K_M",
    },
  ],
  lmstudio_scan: () => [
    {
      path: "C:\\Users\\demo\\.lmstudio\\models\\bartowski\\Llama-3.2-3B-Instruct-GGUF\\Llama-3.2-3B-Instruct-Q4_K_M.gguf",
      name: "Llama-3.2-3B-Instruct-Q4_K_M",
      size: 2_500_000_000,
    },
  ],
  hub_downloads: () => [...state.hubDownloads.values()].map((d) => ({ ...d })),
  hub_download: ({ source, repo, files, name, total }) => {
    const id = newId("dl");
    const entry: HubDownloadView = {
      id,
      source: source as HubSource,
      repo,
      name: name || files[0] || "modèle",
      files: files.length,
      total: total ?? 1_000_000,
      received: 0,
      status: "downloading",
      error: null,
      localId: null,
    };
    state.hubDownloads.set(id, entry);
    emit("hub:progress", { ...entry });
    const tick = () => {
      const d = state.hubDownloads.get(id);
      if (!d || d.status !== "downloading") return;
      const totalBytes = d.total ?? 1_000_000;
      d.received = Math.min(totalBytes, d.received + totalBytes / 5);
      if (d.received >= totalBytes) {
        d.status = "done";
        const localId = d.name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
        d.localId = localId;
        if (!state.locals.some((m) => m.id === localId)) {
          state.locals.push({
            id: localId,
            name: d.name,
            path: `C:\\Users\\demo\\hub\\${localId}.gguf`,
            format: "GGUF v3",
            quantization: null,
            architecture: null,
            contextLength: null,
            sizeBytes: totalBytes,
            chatTemplate: true,
            importedAt: now(),
            loaded: false,
            compatible: "ok",
          });
        }
        emit("hub:progress", { ...d });
        return;
      }
      emit("hub:progress", { ...d });
      state.timers.set(`hub:${id}`, setTimeout(tick, Math.max(4, state.delay * 3)));
    };
    state.timers.set(`hub:${id}`, setTimeout(tick, Math.max(4, state.delay * 3)));
    return id;
  },
  hub_download_pause: ({ id }) => {
    const d = state.hubDownloads.get(id) ?? notFound("Téléchargement");
    if (d.status !== "downloading") throw { code: "invalid_request", message: "téléchargement non actif" };
    d.status = "paused";
    const t = state.timers.get(`hub:${id}`);
    if (t) clearTimeout(t);
    state.timers.delete(`hub:${id}`);
    emit("hub:progress", { ...d });
    return null;
  },
  hub_download_resume: ({ id }) => {
    const d = state.hubDownloads.get(id) ?? notFound("Téléchargement");
    if (d.status !== "paused" && d.status !== "error") {
      throw { code: "invalid_request", message: "téléchargement non en pause" };
    }
    d.status = "downloading";
    d.error = null;
    emit("hub:progress", { ...d });
    const tick = () => {
      const cur = state.hubDownloads.get(id);
      if (!cur || cur.status !== "downloading") return;
      const totalBytes = cur.total ?? 1_000_000;
      cur.received = Math.min(totalBytes, cur.received + totalBytes / 5);
      if (cur.received >= totalBytes) {
        cur.status = "done";
        const localId = cur.name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
        cur.localId = localId;
        if (!state.locals.some((m) => m.id === localId)) {
          state.locals.push({
            id: localId,
            name: cur.name,
            path: `C:\\Users\\demo\\hub\\${localId}.gguf`,
            format: "GGUF v3",
            quantization: null,
            architecture: null,
            contextLength: null,
            sizeBytes: totalBytes,
            chatTemplate: true,
            importedAt: now(),
            loaded: false,
            compatible: "ok",
          });
        }
        emit("hub:progress", { ...cur });
        return;
      }
      emit("hub:progress", { ...cur });
      state.timers.set(`hub:${id}`, setTimeout(tick, Math.max(4, state.delay * 3)));
    };
    state.timers.set(`hub:${id}`, setTimeout(tick, Math.max(4, state.delay * 3)));
    return null;
  },
  hub_download_cancel: ({ id }) => {
    const d = state.hubDownloads.get(id);
    if (d) {
      d.status = "cancelled";
      const t = state.timers.get(`hub:${id}`);
      if (t) clearTimeout(t);
      state.timers.delete(`hub:${id}`);
      emit("hub:progress", { ...d });
    }
    return null;
  },
  hub_download_remove: ({ id }) => {
    state.hubDownloads.delete(id);
    return null;
  },
  read_font_file: ({ path }) => {
    const trimmed = path.trim();
    if (!/\.(woff2|woff|ttf|otf)$/i.test(trimmed)) {
      throw { code: "invalid_request", message: "format de police non pris en charge (woff2, woff, ttf, otf)" };
    }
    const name = (trimmed.split(/[\\/]/).pop() ?? "Police").replace(/\.[^.]+$/, "");
    return { name, base64: "", sizeBytes: 4096 };
  },
  test_integration: ({ id }) => {
    if (id === "rovodev") {
      const r = state.rovo;
      const checks = [
        { key: "acli", ok: r.acliFound, detail: r.acliPath ?? "" },
        { key: "mcp", ok: r.mcpConfigured, detail: r.mcpPath },
        { key: "quota", ok: r.quotaIssue === null, detail: r.quotaIssue ?? "" },
      ];
      return { id, ok: checks.every((c) => c.ok), checks };
    }
    const info = state.integrations.get(id as IntegrationId);
    if (!info) throw notFound("Intégration");
    const checks = [
      { key: "config", ok: info.detected, detail: info.configPath },
      { key: "provider", ok: info.configured, detail: info.configured ? "http://127.0.0.1:11500/v1" : "" },
      { key: "models", ok: info.configured, detail: info.configured ? "3" : "0" },
    ];
    return { id, ok: checks.every((c) => c.ok), checks };
  },
  test_openai_endpoint: ({ baseUrl, apiKey }) => {
    if (!/^https?:\/\//.test(baseUrl.trim())) {
      return { ok: false, models: null, status: null, error: "URL de base invalide" };
    }
    if (apiKey === "bad") {
      return { ok: false, models: null, status: 401, error: "HTTP 401" };
    }
    return { ok: true, models: 3, status: 200, error: null };
  },
  list_importable_sessions: () => [
    {
      source: "free-pi",
      id: "2026-12-14T09-36-54-136Z_01a273e9",
      title: "Lis README",
      cwd: "C:\\work",
      updatedAt: "2026-12-14T09:37:06.000Z",
      messageCount: 3,
    },
    {
      source: "rovodev",
      id: "1de6de0f-8ccb-4d01-992b-58085409b606",
      title: "Greeting Response",
      cwd: "C:\\Users\\demo",
      updatedAt: "2026-12-15T12:53:21.000Z",
      messageCount: 2,
    },
  ],
  code_context: ({ workspace, files }) => {
    const ws = workspace.trim();
    const exists = ws.length > 0;
    const list = (files ?? []).slice(0, 64);
    return {
      workspace: ws,
      exists,
      gitRoot: exists ? ws : null,
      branch: exists ? "feat/v2-lots" : null,
      instructions: exists
        ? [{ path: "AGENTS.md", sizeBytes: 4096, tokens: 1024, exists: true }]
        : [],
      files: list.map((p) => ({
        path: p,
        sizeBytes: p.includes("absent") ? 0 : 2048,
        tokens: p.includes("absent") ? 0 : 512,
        exists: !p.includes("absent"),
      })),
      mcpServers: [...state.mcp.values()].map((s) => ({
        name: s.name,
        connected: s.connected,
        tools: s.tools.map((t) => t.name),
      })),
    };
  },
  code_send: ({ conversationId, parentId, text, model, workspace, agentId }) => {
    const c = conv(conversationId);
    const agent = agentId ? state.agents.get(agentId) : undefined;
    if (agentId && !agent) throw notFound("agent");
    if (!agent) assertModel(model);
    if (!text.trim()) throw { code: "invalid", message: "message vide" };
    const first = c.messages.length === 0;
    const tags = c.summary.tags.filter(
      (t) => t !== "code" && !t.startsWith("ws:") && !t.startsWith("agent:"),
    );
    c.summary.tags = [
      ...tags,
      "code",
      `ws:${workspace}`,
      ...(agent ? [`agent:${agent.id}`] : []),
    ];
    const user: MessageNode = {
      id: newId("msg"),
      parentId,
      role: "user",
      content: [{ type: "text", text }],
      model: null,
      status: "complete",
      error: null,
      usage: null,
      createdAt: now(),
    };
    const assistant: MessageNode = {
      id: newId("msg"),
      parentId: user.id,
      role: "assistant",
      content: [],
      model,
      status: "streaming",
      error: null,
      usage: null,
      createdAt: now(),
    };
    c.messages.push(user, assistant);
    c.activeLeafId = assistant.id;
    c.summary.model = model;
    touch(c);
    startStream(c, assistant, text);
    if (state.delay > 0) {
      // Démonstration du mode Code : tâches, point de contrôle puis édition.
      const at = (key: string, ms: number, fn: () => void) => {
        state.timers.set(`${assistant.id}:${key}`, setTimeout(fn, Math.max(4, ms)));
      };
      at("todos", state.delay * 6, () =>
        emit("code:event", {
          kind: "todos",
          conversationId,
          messageId: assistant.id,
          todos: [
            { content: "Analyser la demande", status: "completed" },
            { content: "Rédiger la réponse", status: "in_progress" },
          ],
        }),
      );
      at("checkpoint", state.delay * 8, () =>
        emit("code:event", {
          kind: "checkpoint",
          conversationId,
          checkpoint: {
            id: `cp-${assistant.id}`,
            conversationId,
            createdAt: now(),
            label: "Avant modification de src/demo.ts",
            files: [{ path: "src/demo.ts", existed: true }],
          },
        }),
      );
      at("edit", state.delay * 10, () =>
        emit("code:event", {
          kind: "edit",
          conversationId,
          messageId: assistant.id,
          path: "src/demo.ts",
          added: 3,
          removed: 1,
          diff: "@@ -1,1 +1,3 @@\n-const demo = false;\n+const demo = true;\n+export const ready = true;",
        }),
      );
    }
    if (first) {
      const title = text.replace(/\s+/g, " ").trim().slice(0, 48) || "Nouvelle conversation";
      c.summary.title = title;
      setTimeout(() => emit("chat:title", { conversationId, title }), 0);
    }
    return structuredClone({ userMessage: user, queued: false });
  },
  code_approve: () => null,
  code_stop: () => null,
  code_events: ({ conversationId }) => {
    const c = conv(conversationId);
    // Événements simulés : une édition factice par fichier écrit dans le transcript.
    const out: CodeEventRecord[] = [];
    let seq = 0;
    for (const m of c.messages) {
      for (const b of m.content) {
        if (b.type !== "tool_use") continue;
        if (b.name !== "edit_file" && b.name !== "write_file") continue;
        const input = (b.input ?? {}) as { path?: string; content?: string };
        const content = input.content ?? "";
        const added = content ? content.split("\n").length : 1;
        out.push({
          id: `evt-${conversationId}-${seq++}`,
          conversationId,
          messageId: m.id,
          ts: m.createdAt,
          kind: "edit",
          payload: {
            path: input.path ?? "fichier.txt",
            added,
            removed: 0,
            diff: `@@ -0,0 +1,${added} @@\n${content
              .split("\n")
              .map((l) => `+${l}`)
              .join("\n")}`,
          },
        });
      }
    }
    return out;
  },
  code_checkpoints: ({ conversationId }) => {
    const c = conv(conversationId);
    return c.messages.length
      ? [
          {
            id: "cp-demo-1",
            conversationId,
            createdAt: c.summary.createdAt,
            label: "Avant modification de src/app.ts",
            files: [{ path: "src/app.ts", existed: true }],
          },
        ]
      : [];
  },
  code_restore: ({ conversationId, checkpointId }) => ({
    id: checkpointId,
    conversationId,
    createdAt: now(),
    label: "Point de contrôle restauré",
    files: [{ path: "src/app.ts", existed: true }],
  }),
  agents_list: () =>
    [...state.agents.values()].map((d) => ({
      ...structuredClone(d),
      installed: ["acli", "node", "python"].includes((d.command.split(/[\\/]/).pop() ?? d.command).toLowerCase()),
      loginCommand: d.auth?.login?.length ? d.auth.login.join(" ") : null,
    })),
  agents_save: ({ definition }) => {
    const id = definition.id.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) {
      throw { code: "invalid_request", message: "identifiant invalide" };
    }
    if (!definition.label.trim()) throw { code: "invalid_request", message: "libellé requis" };
    if (!definition.command.trim()) throw { code: "invalid_request", message: "commande requise" };
    const saved: AgentDefinition = structuredClone({
      ...definition,
      id,
      label: definition.label.trim(),
      description: (definition.description ?? "").trim(),
      command: definition.command.trim(),
      args: definition.args ?? [],
      env: definition.env ?? {},
    });
    state.agents.set(id, saved);
    return structuredClone(saved);
  },
  agents_delete: ({ id }) => {
    if (!state.agents.delete(id)) throw notFound("agent");
    return null;
  },
  agents_test: ({ definition }) => {
    const cmd = definition.command.trim();
    const bin = (cmd.split(/[\\/]/).pop() ?? cmd).toLowerCase();
    const installed = ["acli", "node", "python"].includes(bin);
    if (!installed) {
      return {
        ok: false,
        summary: `commande introuvable : ${cmd}`,
        details: [],
        raw: null,
        authMethods: [],
        installed: false,
      };
    }
    if (definition.kind === "acp") {
      return {
        ok: true,
        summary: "Connexion ACP réussie.",
        details: ["Protocole ACP : version 1", `Agent : ${definition.label}`],
        raw: null,
        protocolVersion: 1,
        authMethods: [],
        installed: true,
      };
    }
    return {
      ok: true,
      summary: "Commande trouvée.",
      details: [`Sortie : ${definition.output === "ndjson" ? "NDJSON" : "texte brut"}`],
      raw: null,
      authMethods: [],
      installed: true,
    };
  },
  agents_import: ({ json }) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      throw { code: "invalid_request", message: "JSON d'agent invalide" };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw { code: "invalid_request", message: "JSON d'agent invalide" };
    }
    const def = parsed as AgentDefinition;
    return impl.agents_save({ definition: def });
  },
  agents_export: ({ id }) => {
    const d = state.agents.get(id);
    if (!d) throw notFound("agent");
    return JSON.stringify(d, null, 2);
  },
  agent_set_secret: () => null,
  code_list_dir: ({ path }) => {
    const p = (path ?? "").replace(/^\/+|\/+$/g, "");
    if (p === "") {
      return [
        { name: "src", path: "src", isDir: true, size: 0 },
        { name: "README.md", path: "README.md", isDir: false, size: 42 },
      ];
    }
    if (p === "src") {
      return [
        { name: "main.rs", path: "src/main.rs", isDir: false, size: 120 },
        { name: "lib.ts", path: "src/lib.ts", isDir: false, size: 80 },
      ];
    }
    throw { code: "invalid_request", message: `dossier introuvable : ${p}` };
  },
  code_read_file: ({ path }) => {
    const content = state.files.get(path);
    if (content === undefined) {
      throw { code: "invalid_request", message: "fichier binaire : aperçu texte impossible" };
    }
    return content
      .split("\n")
      .map((line, i) => `${String(i + 1).padStart(5)}  ${line}`)
      .join("\n");
  },
  code_read_raw: ({ path }) => {
    const content = state.files.get(path);
    if (content === undefined) {
      throw { code: "invalid_request", message: "fichier binaire : édition impossible" };
    }
    return content;
  },
  code_write_file: ({ path, content }) => {
    if (!state.files.has(path)) {
      throw { code: "not_found", message: "fichier introuvable" };
    }
    state.files.set(path, content);
    return content.length;
  },
  terminal_open: ({ id, workspace }) => {
    state.terminals.set(id, { workspace, input: "" });
    setTimeout(() => {
      if (!state.terminals.has(id)) return;
      emit("terminal:data", {
        id,
        data: `Confluo — terminal simulé\r\n${workspace}> `,
      });
    }, 0);
    return null;
  },
  terminal_write: ({ id, data }) => {
    const term = state.terminals.get(id);
    if (!term) throw { code: "invalid_request", message: "terminal fermé ou inconnu" };
    const reply = (text: string) => emit("terminal:data", { id, data: text });
    for (const ch of data) {
      if (ch === "\u0003") {
        term.input = "";
        reply("^C\r\n" + term.workspace + "> ");
      } else if (ch === "\r" || ch === "\n") {
        const line = term.input.trim();
        term.input = "";
        reply("\r\n");
        if (!line) {
          reply(term.workspace + "> ");
        } else if (line === "clear" || line === "cls") {
          reply("\x1b[2J\x1b[H" + term.workspace + "> ");
        } else if (line === "pwd") {
          reply(term.workspace + "\r\n" + term.workspace + "> ");
        } else if (line === "ls" || line === "dir") {
          reply("README.md  src/\r\n" + term.workspace + "> ");
        } else if (line === "help") {
          reply(
            "Commandes simulées : help, pwd, ls, echo <texte>, clear\r\n" + term.workspace + "> ",
          );
        } else if (line.startsWith("echo ")) {
          reply(line.slice(5) + "\r\n" + term.workspace + "> ");
        } else {
          reply(`commande inconnue : ${line}\r\n` + term.workspace + "> ");
        }
      } else if (ch === "\u007f" || ch === "\b") {
        if (term.input.length > 0) {
          term.input = term.input.slice(0, -1);
          reply("\b \b");
        }
      } else if (ch >= " ") {
        term.input += ch;
        reply(ch);
      }
    }
    return null;
  },
  terminal_resize: () => null,
  terminal_close: ({ id }) => {
    state.terminals.delete(id);
    emit("terminal:exit", { id, code: null });
    return null;
  },
  mcp_list_servers: () => [...state.mcp.values()].map((s) => structuredClone(s)),
  mcp_save_server: ({ config }) => {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(config.name)) {
      throw { code: "invalid_request", message: "nom de serveur invalide" };
    }
    if (config.type === "stdio" ? !config.command?.trim() : !config.url?.trim()) {
      throw { code: "invalid_request", message: "commande ou URL manquante" };
    }
    const view: McpServerView = {
      ...config,
      args: config.args ?? [],
      env: config.env ?? {},
      headers: config.headers ?? {},
      enabled: config.enabled ?? true,
      connected: config.enabled ?? true,
      error: null,
      tools: (config.enabled ?? true)
        ? [
            {
              name: "decompile",
              description: `Outil simulé de ${config.name}`,
              inputSchema: { type: "object", properties: {} },
            },
          ]
        : [],
    };
    state.mcp.set(config.name, view);
    return [...state.mcp.values()].map((s) => structuredClone(s));
  },
  mcp_delete_server: ({ name }) => {
    state.mcp.delete(name);
    return [...state.mcp.values()].map((s) => structuredClone(s));
  },
  mcp_import_config: ({ configJson }) => {
    let parsed: { mcpServers?: Record<string, { command?: string; args?: string[]; url?: string; disabled?: boolean }> };
    try {
      parsed = JSON.parse(configJson);
    } catch {
      throw { code: "invalid_request", message: "JSON illisible" };
    }
    const servers = parsed.mcpServers;
    if (!servers || typeof servers !== "object") {
      throw { code: "invalid_request", message: "clé « mcpServers » absente" };
    }
    let imported = 0;
    for (const [rawName, entry] of Object.entries(servers)) {
      const name = rawName.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 32);
      if (!name) continue;
      if (entry.command) {
        state.mcp.set(name, {
          name,
          type: "stdio",
          command: entry.command,
          args: entry.args ?? [],
          env: {},
          headers: {},
          enabled: !entry.disabled,
          connected: !entry.disabled,
          error: null,
          tools: [{ name: "decompile", description: "Outil simulé", inputSchema: {} }],
        });
        imported += 1;
      } else if (entry.url) {
        state.mcp.set(name, {
          name,
          type: "http",
          url: entry.url,
          args: [],
          env: {},
          headers: {},
          enabled: !entry.disabled,
          connected: !entry.disabled,
          error: null,
          tools: [],
        });
        imported += 1;
      }
    }
    if (!imported) throw { code: "invalid_request", message: "aucun serveur exploitable" };
    return [...state.mcp.values()].map((s) => structuredClone(s));
  },
  mcp_refresh: () => [...state.mcp.values()].map((s) => structuredClone(s)),
  transcribe_audio: ({ audioBase64 }) => {
    if (!audioBase64) throw { code: "invalid_request", message: "enregistrement vide" };
    return "Transcription simulée de votre dictée.";
  },
  save_download: ({ filename }) => `C:\\Users\\demo\\Downloads\\${filename}`,
  tts_list_voices: () => [
    { name: "Microsoft Hortense Desktop", lang: "fr-FR", gender: "Female" },
    { name: "Microsoft David Desktop", lang: "en-US", gender: "Male" },
  ],
  tts_speak: () => null,
  tts_stop: () => null,
  local_list_models: () => structuredClone(state.locals),
  local_scan_models: () => structuredClone(state.locals),
  local_import_model: ({ path }) => {
    const trimmed = path.trim();
    if (!trimmed) throw { code: "invalid_request", message: "chemin vide" };
    if (!trimmed.toLowerCase().endsWith(".gguf") && !trimmed.includes("\\") && !trimmed.includes("/")) {
      throw { code: "local_model", message: "format non pris en charge : choisissez un fichier .gguf" };
    }
    const stem = trimmed.split(/[\\/]/).pop()?.replace(/\.gguf$/i, "") || "modele";
    const id = stem.toLowerCase().replace(/[^a-z0-9._-]/g, "-");
    if (!state.locals.some((m) => m.id === id)) {
      state.locals.push({
        id,
        name: stem,
        path: trimmed,
        format: "GGUF v3",
        quantization: "Q4_K_M",
        architecture: "qwen2",
        contextLength: 8192,
        sizeBytes: 1_930_000_000,
        chatTemplate: true,
        importedAt: new Date().toISOString(),
        loaded: false,
        compatible: "ok",
      });
    }
    return structuredClone(state.locals);
  },
  local_remove_model: ({ id }) => {
    state.locals = state.locals.filter((m) => m.id !== id);
    return structuredClone(state.locals);
  },
  local_load_model: ({ id }) => {
    const m = state.locals.find((x) => x.id === id);
    if (!m) throw { code: "local_model", message: `modèle local introuvable : ${id}` };
    for (const x of state.locals) x.loaded = x.id === id;
    return structuredClone(state.locals);
  },
  import_session: ({ source, id }) => {
    const tag = `import:${source}:${id}`;
    for (const c of state.conversations.values()) {
      if (c.summary.tags.includes(tag)) return structuredClone(c.summary);
    }
    const t = now();
    const summary: ConversationSummary = {
      id: newId("conv"),
      title: id.slice(0, 40),
      model: null,
      pinned: false,
      tags: [tag],
      createdAt: t,
      updatedAt: t,
    };
    const user: MessageNode = {
      id: newId("msg"),
      parentId: null,
      role: "user",
      content: [{ type: "text", text: `Session importée (${source})` }],
      model: null,
      status: "complete",
      error: null,
      usage: null,
      createdAt: t,
    };
    const assistant: MessageNode = {
      id: newId("msg"),
      parentId: user.id,
      role: "assistant",
      content: [{ type: "text", text: "Contenu de la session importée." }],
      model: null,
      status: "complete",
      error: null,
      usage: null,
      createdAt: t,
    };
    state.conversations.set(summary.id, {
      summary,
      messages: [user, assistant],
      activeLeafId: assistant.id,
    });
    return structuredClone(summary);
  },
};

export async function mockCall<K extends keyof Commands>(
  cmd: K,
  args: Commands[K][0],
): Promise<Commands[K][1]> {
  // Asynchrone comme l'IPC réelle.
  await Promise.resolve();
  const fn = impl[cmd] as (a: Commands[K][0]) => Commands[K][1];
  return fn(args);
}
