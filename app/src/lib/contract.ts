/**
 * Contrat IPC entre le frontend et le backend Tauri (app/src-tauri).
 * SOURCE DE VÉRITÉ : toute modification doit être répercutée côté Rust.
 *
 * Conventions :
 * - DTO en camelCase.
 * - `ContentBlock` et `ChatChunk` sont transmis tels que sérialisés par
 *   `confluo-core` (tag `type`, champs snake_case).
 * - Arguments d'`invoke` en camelCase (Tauri 2 les convertit en snake_case).
 */

// ---------- Types de confluo-core (snake_case) ----------

export type ImageSource =
  | { type: "base64"; media_type: string; data: string }
  | { type: "url"; url: string };

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: ImageSource }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error: boolean }
  | { type: "thinking"; text: string; signature?: string };

/** Effort de réflexion (cf. `ReasoningEffort` de confluo-core). */
export type ReasoningEffort = "low" | "medium" | "high" | "max";

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cached_tokens?: number;
}

export type FinishReason =
  | "stop"
  | "length"
  | "tool_calls"
  | "content_filter"
  | { other: string };

export type ChatChunk =
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; text: string }
  | { type: "tool_call_delta"; index: number; id?: string; name?: string; arguments_delta: string }
  | { type: "usage"; usage: Usage }
  | { type: "finish"; reason: FinishReason };

// ---------- DTO (camelCase) ----------

export type SourceKind = "cloud" | "local_server" | "local_engine";

export interface ModelCapabilities {
  vision: boolean;
  tools: boolean;
  jsonMode: boolean;
  reasoning: boolean;
  maxContext?: number | null;
}

export interface ModelEntry {
  /** `source/modèle`, ex. `openai/gpt-4o` */
  id: string;
  source: string;
  model: string;
  displayName: string;
  kind: SourceKind;
  capabilities: ModelCapabilities;
}

export type ProviderKind = "openai" | "anthropic" | "ollama" | "openai_compatible";

export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  displayName: string;
  baseUrl?: string | null;
  headers: Record<string, string>;
  enabled: boolean;
  local: boolean;
  /** Modèles ajoutés à la main (ou importés), fusionnés avec `/models`. */
  models?: ManualModel[];
}

export interface ManualModel {
  id: string;
  displayName?: string | null;
}

export interface ProviderEntry {
  config: ProviderConfig;
  /** La clé n'est jamais renvoyée : seulement « configurée ou non ». */
  hasApiKey: boolean;
}

export interface ApiError {
  code: string;
  message: string;
}

export interface ProviderTestResult {
  ok: boolean;
  error?: ApiError | null;
  modelCount?: number | null;
  /** Premiers identifiants de modèles listés par le fournisseur. */
  models?: string[];
}

export interface ConversationSummary {
  id: string;
  title: string;
  model: string | null;
  pinned: boolean;
  tags: string[];
  /** ISO 8601 */
  createdAt: string;
  updatedAt: string;
}

export type Role = "system" | "user" | "assistant" | "tool";
export type MessageStatus = "complete" | "streaming" | "error" | "cancelled";

export interface MessageNode {
  id: string;
  parentId: string | null;
  role: Role;
  content: ContentBlock[];
  /** `source/modèle` ayant produit la réponse (assistant) */
  model: string | null;
  status: MessageStatus;
  error: ApiError | null;
  usage: Usage | null;
  createdAt: string;
}

export interface ConversationDetail {
  conversation: ConversationSummary;
  /** Tous les nœuds de l'arbre (toutes branches). */
  messages: MessageNode[];
  activeLeafId: string | null;
}

export type Theme = "dark" | "light" | "system";
export type Density = "compact" | "comfortable";

export interface AppearanceSettings {
  theme: Theme;
  /** Couleur hex `#rrggbb` */
  accent: string;
  fontUi: string;
  fontMono: string;
  /** px */
  fontSize: number;
  density: Density;
  /** Palette de tons (graphite, minuit, foret, oled…) ou `custom-<slug>`. */
  palette: string;
  /** Palettes créées par l'utilisateur (1 à 3 couleurs chacune). */
  customPalettes: CustomPalette[];
  animations: boolean;
}

export interface CustomPalette {
  /** Identifiant `custom-<slug>`. */
  id: string;
  name: string;
  /** 1 à 3 couleurs hex `#rrggbb` ; la première est la couleur primaire. */
  colors: string[];
}

export interface ServerSettings {
  enabled: boolean;
  port: number;
  requireToken: boolean;
  corsOrigins: string[];
  logPrompts: boolean;
}

export interface TtsVoice {
  name: string;
  lang: string;
  gender: string;
}

export interface VoiceSettings {
  /** Lit automatiquement les réponses à voix haute (TTS système). */
  speakReplies: boolean;
  ttsVoice: string | null;
  /** Débit de lecture (0,5 à 2). */
  rate: number;
  /** Fournisseur de dictée (vide = premier fournisseur compatible OpenAI). */
  transcribeProvider: string | null;
  transcribeModel: string;
  /** Langue de dictée BCP 47 (ex. fr-FR), vide = auto. */
  language: string | null;
  /** `local` (Whisper intégré) ou `provider` (API /audio/transcriptions). */
  transcribeSource: "local" | "provider";
}

export interface AppSettings {
  appearance: AppearanceSettings;
  language: "fr" | "en";
  server: ServerSettings;
  privacyMode: boolean;
  sendOnEnter: boolean;
  defaultModel: string | null;
  voice: VoiceSettings;
  profileEmail: string;
}

export type IntegrationId = "free-pi" | "pi";

export interface IntegrationInfo {
  id: IntegrationId;
  configPath: string;
  detected: boolean;
  configured: boolean;
}

export interface IntegrationCheck {
  key: string;
  ok: boolean;
  detail: string;
}

export interface IntegrationTestResult {
  id: string;
  ok: boolean;
  checks: IntegrationCheck[];
}

/** Résultat de test d'un endpoint compatible OpenAI. */
export interface EndpointTest {
  ok: boolean;
  models: number | null;
  status: number | null;
  error: string | null;
}

export type SessionSource = "free-pi" | "pi" | "rovodev";

/** Police personnalisée importée depuis le disque. */
export interface FontFile {
  name: string;
  base64: string;
  sizeBytes: number;
}

export type McpKind = "stdio" | "http";

export interface McpServerConfig {
  name: string;
  type: McpKind;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  url?: string | null;
  headers?: Record<string, string>;
  enabled?: boolean;
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: unknown;
}

export interface McpServerView extends McpServerConfig {
  type: McpKind;
  args: string[];
  env: Record<string, string>;
  headers: Record<string, string>;
  enabled: boolean;
  connected: boolean;
  error?: string | null;
  tools: McpToolInfo[];
}

export type CodeApprovalDecision = "allow" | "always" | "deny";

/** Mode de permission des outils du mode Code (vocabulaire Claude Desktop). */
export type ApprovalLevel = "manual" | "acceptEdits" | "plan" | "auto" | "bypass";

/** Fichier du contexte du mode Code (instruction projet ou fichier inclus). */
export interface ContextFile {
  path: string;
  sizeBytes: number;
  tokens: number;
  exists: boolean;
}

export interface McpContextServer {
  name: string;
  connected: boolean;
  tools: string[];
}

/** Contexte du mode Code : dossier, Git, instructions, fichiers, MCP. */
export interface CodeContextInfo {
  workspace: string;
  exists: boolean;
  gitRoot: string | null;
  branch: string | null;
  instructions: ContextFile[];
  files: ContextFile[];
  mcpServers: McpContextServer[];
}

/** Requête journalisée (onglet Diagnostics) — jamais de prompt ni de clé. */
export interface RequestRecord {
  id: string;
  ts: string;
  source: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number | null;
  status: string;
  errorRedacted: string | null;
  client: string | null;
}

export interface CodeApprovalRequest {
  requestId: string;
  conversationId: string;
  tool: string;
  summary: string;
}

/** Tâche du plan de travail (outil `todo_write`). */
export interface TodoItem {
  content: string;
  status: "pending" | "in_progress" | "completed";
}

/** Point de contrôle du mode Code (avant un tour d'édition). */
export interface CheckpointFile {
  path: string;
  existed: boolean;
}

export interface Checkpoint {
  id: string;
  conversationId: string;
  createdAt: string;
  label: string;
  files: CheckpointFile[];
}

/** Événement persisté du mode Code (édition avec diff, tâches). */
export interface CodeEventRecord {
  id: string;
  conversationId: string;
  messageId: string | null;
  ts: string;
  kind: string;
  payload: unknown;
}

/** Événements typés émis par l'agent du mode Code (`code:event`). */
export type CodeEvent =
  | {
      kind: "tool_start";
      conversationId: string;
      messageId: string;
      toolUseId: string;
      name: string;
      input: unknown;
    }
  | {
      kind: "tool_progress";
      conversationId: string;
      messageId: string;
      toolUseId: string;
      lines: string[];
    }
  | {
      kind: "tool_end";
      conversationId: string;
      messageId: string;
      toolUseId: string;
      name: string;
      isError: boolean;
      durationMs: number;
      outputPreview: string;
    }
  | {
      kind: "edit";
      conversationId: string;
      messageId: string;
      path: string;
      added: number;
      removed: number;
      diff: string;
    }
  | { kind: "todos"; conversationId: string; messageId: string; todos: TodoItem[] }
  | { kind: "checkpoint"; conversationId: string; checkpoint: Checkpoint }
  | { kind: "queue"; conversationId: string; pending: string[] }
  | { kind: "finished"; conversationId: string; reason: string };

export interface ImportableSession {
  source: SessionSource;
  id: string;
  title: string;
  cwd?: string | null;
  updatedAt?: string | null;
  messageCount: number;
}

export interface LocalModel {
  id: string;
  name: string;
  path: string;
  format: string;
  quantization: string | null;
  architecture: string | null;
  contextLength: number | null;
  sizeBytes: number;
  chatTemplate: boolean;
  importedAt: string;
  loaded: boolean;
  /** ok ≤ 5 Go, warn ≤ 10 Go, heavy au-delà. */
  compatible: "ok" | "warn" | "heavy";
}

export interface EngineProgress {
  kind: string;
  name: string;
  received: number;
  total: number | null;
  done: boolean;
  error: string | null;
}

export interface HfRepo {
  id: string;
  downloads: number;
  likes: number;
  updated?: string | null;
}

export interface GgufFile {
  path: string;
  size: number;
  quant?: string | null;
  /** Nom à tirer avec Ollama (`hf.co/<repo>:<quant>`). */
  ollamaName: string;
  /** Parties d'un GGUF découpé, la principale d'abord. */
  parts?: string[];
}

/** Hub de modèles interrogeable. */
export type HubSource = "huggingface" | "modelscope";

export type HubDownloadStatus = "downloading" | "paused" | "done" | "error" | "cancelled";

/** Téléchargement direct d'un GGUF depuis un hub (avec pause / reprise). */
export interface HubDownloadView {
  id: string;
  source: HubSource;
  repo: string;
  name: string;
  /** Nombre de parties (1 pour un GGUF simple). */
  files: number;
  total: number | null;
  received: number;
  status: HubDownloadStatus;
  error: string | null;
  /** `local/<id>` une fois importé dans le moteur local. */
  localId: string | null;
}

export interface OllamaModel {
  name: string;
  size: number;
  modifiedAt?: string | null;
  family?: string | null;
  parameterSize?: string | null;
  quantization?: string | null;
}

export interface LocalGguf {
  path: string;
  name: string;
  size: number;
}

export interface PullProgress {
  pullId: string;
  status: string;
  total?: number | null;
  completed?: number | null;
}

export interface PullDone {
  pullId: string;
  name: string;
  error?: ApiError | null;
}

export interface RovoStatus {
  acliPath: string | null;
  acliFound: boolean;
  account: string | null;
  configPath: string;
  mcpPath: string;
  mcpConfigured: boolean;
  /** Dernière erreur de quota trouvée dans les logs Rovo Dev. */
  quotaIssue: string | null;
  lastError: string | null;
}

export interface ServerStatus {
  running: boolean;
  url: string | null;
  port: number;
  requireToken: boolean;
  hasToken: boolean;
  error: string | null;
}

// ---------- Commandes : nom → [arguments, résultat] ----------

/** Entrée du volet Fichiers du mode Code. */
export interface CodeFileEntry {
  name: string;
  /** Chemin relatif au dossier de travail (séparateur `/`). */
  path: string;
  isDir: boolean;
  size: number;
}

/** Famille de fournisseur d'agent du mode Code : ACP stdio ou enveloppe CLI. */
export type AgentKind = "acp" | "cli";
export type CliOutput = "text" | "ndjson";

export interface AgentAuth {
  /** Commande de vérification (code de sortie 0 = connecté). */
  check: string[];
  /** Commande de connexion à lancer par l'utilisateur. */
  login: string[];
}

export interface AgentDefinition {
  id: string;
  kind: AgentKind;
  label: string;
  description: string;
  command: string;
  args: string[];
  /** Valeurs `secret:<nom>` résolues dans le trousseau au lancement. */
  env: Record<string, string>;
  auth?: AgentAuth | null;
  output: CliOutput;
  timeoutSecs?: number | null;
}

/** Définition + présence de la commande sur le PC. */
export interface AgentView extends AgentDefinition {
  installed: boolean;
  loginCommand?: string | null;
}

export interface AgentTestResult {
  ok: boolean;
  summary: string;
  details: string[];
  raw?: string | null;
  protocolVersion?: number | null;
  authMethods: string[];
  installed: boolean;
}

export interface Commands {
  list_models: [Record<string, never>, ModelEntry[]];
  list_providers: [Record<string, never>, ProviderEntry[]];
  /** apiKey : null/absent = inchangée, "" = supprimée */
  save_provider: [{ config: ProviderConfig; apiKey?: string | null }, ProviderEntry];
  delete_provider: [{ id: string }, null];
  test_provider: [{ id: string }, ProviderTestResult];
  list_conversations: [{ query?: string | null }, ConversationSummary[]];
  get_conversation: [{ id: string }, ConversationDetail];
  create_conversation: [{ model?: string | null }, ConversationSummary];
  rename_conversation: [{ id: string; title: string }, null];
  set_conversation_pinned: [{ id: string; pinned: boolean }, null];
  delete_conversation: [{ id: string }, null];
  export_conversation: [{ id: string; format: "markdown" | "json" }, string];
  set_active_leaf: [{ conversationId: string; leafId: string }, null];
  send_message: [
    {
      conversationId: string;
      parentId: string | null;
      text: string;
      /** Fichiers lus (`<file path=…>`) et images base64, placés avant le texte. */
      attachments?: ContentBlock[] | null;
      model: string;
      /** null = défaut du modèle. */
      effort?: ReasoningEffort | null;
    },
    { userMessage: MessageNode; assistantMessage: MessageNode },
  ];
  /** Nouvelle réponse sœur sous le message utilisateur donné. */
  regenerate: [
    { conversationId: string; userMessageId: string; model: string; effort?: ReasoningEffort | null },
    { assistantMessage: MessageNode },
  ];
  stop_generation: [{ messageId: string }, null];
  get_settings: [Record<string, never>, AppSettings];
  save_settings: [{ settings: AppSettings }, AppSettings];
  server_status: [Record<string, never>, ServerStatus];
  /** Renvoie le nouveau token UNE seule fois pour affichage/copie. */
  regenerate_server_token: [Record<string, never>, string];
  list_integrations: [Record<string, never>, IntegrationInfo[]];
  /** Journal des dernières requêtes (Chat, Code, passerelle locale). */
  list_requests: [{ limit?: number | null }, RequestRecord[]];
  clear_requests: [Record<string, never>, null];
  /** Écrit le fournisseur `confluo` dans la config du client (sauvegarde .bak). */
  configure_integration: [{ id: string }, IntegrationInfo];
  /** Teste une intégration (client CLI auto-configuré ou Rovo Dev). */
  test_integration: [{ id: string }, IntegrationTestResult];
  /** Teste un endpoint compatible OpenAI (`GET {base}/models`). */
  test_openai_endpoint: [{ baseUrl: string; apiKey?: string | null }, EndpointTest];
  /** Diagnostic Rovo Dev (acli, quota, MCP). */
  rovodev_status: [Record<string, never>, RovoStatus];
  /** Ajoute Confluo comme serveur MCP dans ~/.rovodev/mcp.json. */
  configure_rovodev_mcp: [{ command?: string | null }, RovoStatus];
  /** Catalogue complet d'un client connu (`free-pi`), absent de `/models`. */
  import_catalog: [{ id: string }, ManualModel[]];
  /** Recherche de dépôts GGUF sur Hugging Face (ou saisie directe `user/repo`). */
  hf_search: [{ query: string }, HfRepo[]];
  /** Fichiers `.gguf` d'un dépôt (regroupés par quantification). */
  hf_files: [{ repo: string }, GgufFile[]];
  /** Tire un modèle Hugging Face via la source Ollama ; renvoie l'id du pull. */
  pull_model: [{ name: string; providerId?: string | null }, string];
  cancel_pull: [{ pullId: string }, null];
  /** Recherche unifiée sur un hub (Hugging Face ou ModelScope). */
  hub_search: [{ source: HubSource; query: string }, HfRepo[]];
  /** Fichiers GGUF d'un dépôt sur un hub. */
  hub_files: [{ source: HubSource; repo: string }, GgufFile[]];
  /** Modèles déjà installés dans Ollama. */
  ollama_installed: [{ providerId?: string | null }, OllamaModel[]];
  /** Fichiers GGUF déjà présents dans les dossiers LM Studio. */
  lmstudio_scan: [Record<string, never>, LocalGguf[]];
  /** Téléchargements de hubs connus (en cours, en pause, terminés). */
  hub_downloads: [Record<string, never>, HubDownloadView[]];
  /** Démarre un téléchargement direct (reprise automatique d'un `.part` existant). */
  hub_download: [
    { source: HubSource; repo: string; files: string[]; name: string; total?: number | null },
    string,
  ];
  hub_download_pause: [{ id: string }, null];
  hub_download_resume: [{ id: string }, null];
  hub_download_cancel: [{ id: string }, null];
  hub_download_remove: [{ id: string }, null];
  /** Sessions free-pi / pi / Rovo Dev trouvées sur la machine. */
  list_importable_sessions: [Record<string, never>, ImportableSession[]];
  /** Recopie une session en conversation Confluo (idempotent). */
  import_session: [{ source: SessionSource; id: string }, ConversationSummary];
  /** Mode Code : envoie une tâche à l'agent dans un dossier de travail. */
  code_send: [
    {
      conversationId: string;
      parentId: string | null;
      text: string;
      model: string;
      workspace: string;
      /** Fichiers relatifs au dossier inclus dans le prompt système. */
      contextFiles?: string[];
      approvalLevel?: ApprovalLevel;
      /** Fournisseur d'agent (ACP ou CLI) ; prioritaire sur `model` s'il est fourni. */
      agentId?: string | null;
    },
    {
      /** `null` quand la correction a été mise en file (tour déjà en cours). */
      userMessage: MessageNode | null;
      queued: boolean;
    },
  ];
  /** Répond à une demande d'approbation d'outil (`code:approval`). */
  code_approve: [
    { requestId: string; decision: CodeApprovalDecision; message?: string | null },
    null,
  ];
  code_stop: [{ conversationId: string }, null];
  /** Événements persistés (éditions, tâches) d'une conversation Code. */
  code_events: [{ conversationId: string; limit?: number | null }, CodeEventRecord[]];
  /** Points de contrôle d'une conversation Code. */
  code_checkpoints: [{ conversationId: string }, Checkpoint[]];
  /** Restaure les fichiers d'un point de contrôle dans le dossier de travail. */
  code_restore: [
    { conversationId: string; checkpointId: string; workspace: string },
    Checkpoint,
  ];
  /** Contexte du mode Code : dossier, Git, instructions, fichiers, MCP. */
  code_context: [{ workspace: string; files: string[] }, CodeContextInfo];
  /** Liste un dossier du projet (volet Fichiers du mode Code). */
  code_list_dir: [{ workspace: string; path: string }, CodeFileEntry[]];
  /** Lit un fichier texte du projet (numéroté, 200 Ko max). */
  code_read_file: [{ workspace: string; path: string }, string];
  /** Lit le contenu brut d'un fichier texte pour l'éditeur (512 Ko max). */
  code_read_raw: [{ workspace: string; path: string }, string];
  /** Enregistre le contenu texte d'un fichier existant du projet. */
  code_write_file: [{ workspace: string; path: string; content: string }, number];
  /** Ouvre un terminal interactif (shell du dossier de travail). */
  terminal_open: [{ id: string; workspace: string; cols?: number; rows?: number }, null];
  /** Écrit dans le stdin du terminal interactif. */
  terminal_write: [{ id: string; data: string }, null];
  /** Redimensionne le terminal interactif. */
  terminal_resize: [{ id: string; cols: number; rows: number }, null];
  /** Ferme le terminal interactif. */
  terminal_close: [{ id: string }, null];
  /** Fournisseurs d'agents du mode Code (ACP / CLI). */
  agents_list: [Record<string, never>, AgentView[]];
  agents_save: [{ definition: AgentDefinition }, AgentDefinition];
  agents_delete: [{ id: string }, null];
  agents_test: [{ definition: AgentDefinition }, AgentTestResult];
  agents_import: [{ json: string }, AgentDefinition];
  agents_export: [{ id: string }, string];
  agent_set_secret: [{ agentId: string; name: string; value?: string | null }, null];
  /** Serveurs MCP configurés (état de connexion et outils). */
  mcp_list_servers: [Record<string, never>, McpServerView[]];
  mcp_save_server: [{ config: McpServerConfig }, McpServerView[]];
  mcp_delete_server: [{ name: string }, McpServerView[]];
  /** Importe un contenu `claude_desktop_config.json` (clé mcpServers). */
  mcp_import_config: [{ configJson: string }, McpServerView[]];
  mcp_refresh: [Record<string, never>, McpServerView[]];
  /** Lit une police personnalisée sur le disque (woff2/woff/ttf/otf). */
  read_font_file: [{ path: string }, FontFile];
  /** Transcrit un enregistrement audio (base64) en texte (dictée). */
  transcribe_audio: [{ audioBase64: string; mimeType: string }, string];
  save_download: [{ filename: string; content: string }, string];
  tts_list_voices: [Record<string, never>, TtsVoice[]];
  tts_speak: [{ text: string; voice?: string | null; rate: number }, null];
  tts_stop: [Record<string, never>, null];
  /** Modèles GGUF présents sur le disque (moteur llama.cpp local). */
  local_list_models: [Record<string, never>, LocalModel[]];
  local_import_model: [{ path: string }, LocalModel[]];
  local_scan_models: [Record<string, never>, LocalModel[]];
  local_remove_model: [{ id: string }, LocalModel[]];
  /** Démarre le moteur local pour ce modèle (télécharge llama-server si besoin). */
  local_load_model: [{ id: string }, LocalModel[]];
}

// ---------- Événements ----------

export interface ChatChunkEvent {
  conversationId: string;
  messageId: string;
  chunk: ChatChunk;
}

export interface ChatDoneEvent {
  conversationId: string;
  messageId: string;
  status: Exclude<MessageStatus, "streaming">;
  error: ApiError | null;
  usage: Usage | null;
  model: string;
}

export interface ChatTitleEvent {
  conversationId: string;
  title: string;
}

export interface Events {
  "chat:chunk": ChatChunkEvent;
  "chat:done": ChatDoneEvent;
  "chat:title": ChatTitleEvent;
  "pull:progress": PullProgress;
  "pull:done": PullDone;
  "hub:progress": HubDownloadView;
  "code:approval": CodeApprovalRequest;
  "code:event": CodeEvent;
  "engine:progress": EngineProgress;
  /** Données du terminal interactif du mode Code. */
  "terminal:data": { id: string; data: string };
  /** Fin du processus du terminal interactif. */
  "terminal:exit": { id: string; code: number | null };
}
