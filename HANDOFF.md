# CONFLUO — Rapport de Reprise (Handoff)

**But** : Ce fichier permet à tout agent ou modèle de reprendre le travail exactement là où l'agent principal s'est arrêté en cas d'interruption brutale.

**Dernière mise à jour** : 2026-12-14 12:58 UTC

**Instruction** : Lire ce fichier en premier, puis `CLAUDE.md`, puis les skills du projet `.claude/skills/hub-*/SKILL.md` selon le domaine.

---

## Résumé exécutif

**État** : Workspace Cargo vert sur 3 crates (`core`, `providers`, `store` = 65 tests passant) ; 10 erreurs de compilation sur `server` et `cli` dus à code incomplet d'un sous-agent antérieur. **Prochaine action prioritaire** : l'agent principal réécrit `server/src/server.rs` (axum gateway) et `cli/src/main.rs` (commandes) en fonction des briefs détaillés conservés en `tmp_rovodev_brief_*.txt`. Frontend `app/` = 30 fichiers incomplets (React rétrogradé, npm install jamais abouti), sera repris en Phase 2.

---

## Décisions de cadrage et techniques figées

| Aspect | Décision |
|--------|----------|
| **Nom produit** | Confluo (choisi par l'utilisateur) ; binaire CLI `confluo` |
| **Dépôt** | Local `C:\Users\The Konqueror\Documents\projets\Lavaley-cli\confluo` ; pas de remote GitHub pour l'instant |
| **Clients test** | free-pi-cli et rovodev comme clients du serveur local OpenAI-compatible sur `http://127.0.0.1:11500/v1` |
| **Port serveur par défaut** | 11500, bind `127.0.0.1` uniquement ; refuser non-loopback sans token |
| **Gestionnaire paquets JS** | npm (pnpm/corepack absents) ; `npm --prefix app run tauri dev` pour lancer l'app |
| **Stack Rust** | Tauri 2.x (NE PAS 3.0-alpha), tokio, axum 0.8.9, reqwest 0.13.5 (feature query NON activée), sqlx 0.9.1 (statique), keyring 4.2 API v1, wiremock 0.6.5 |
| **Stockage** | SQLite via sqlx (migrations embarquées, WAL, foreign_keys ON) ; conversations en arbre, FTS5 |
| **GPU** | Détection automatique ; choix manuel si plusieurs (Phase 2) |
| **Apparence** | Sombre par défaut ; accent lave #f2622e ; choix utilisateur de police UI/mono, thème, accent, taille, densité |
| **Phases** | 1 (MVP : server + CLI + UI chat basique) → 2 (llama.cpp, GGUF, détection hardware) → 3 (MCP, artifacts, arbre) → 4 (RAG, whisper, sandbox, mise à jour) |

---

## Environnement et pièges

- **Système** : Windows, PowerShell. Rust 1.99.1, Node 26.13, npm 11.20, git 2.56.
- **Politique exécution PowerShell** : .ps1 non signés bloqués ; toujours démarrer commandes par `$ErrorActionPreference='Continue';` et lancer cargo/npm via `cmd /c "... 2>&1"` sinon stderr = erreur.
- **Processus existants** : Ne JAMAIS tuer cargo/rustc/node déjà présents (build hana_pro_vpn, free-pi-cli, serveurs MCP).
- **Commandes longues** : Passer en arrière-plan si > 60 s (option `background=True`, poller le PID, rediriger vers `tmp_rovodev_*.log`).
- **Outil create_file** : Défaillance aléatoire 'outside workspace' — relancer suffit ; éviter paralléliser suppression + création du même fichier.
- **Commits git** : `git -c user.name="Confluo Dev" -c user.email="dev@confluo.local" commit`
- **Features crates** :
  - `reqwest 0.13.5` : json, stream, rustls ; query string DANS l'URL (pas de feature `query`) ; `read_timeout` = timeout d'inactivité pour streams
  - `sqlx 0.9.1` : runtime-tokio, sqlite ; requêtes runtime (query/query_as) + FromRow, PAS macros query! (pas de DATABASE_URL)
  - `keyring 4.2` API v1 : Entry::new(service, user)?, get_password, set_password, delete_credential, Error::NoEntry
  - `Anthropic` : en-tête anthropic-version: 2026-10-21
  - `axum 0.8.9`, `tower-http 0.7.1` : vérifier API exacte dans docs avant usage

---

## Architecture et état par crate

| Crate | Statut | Commit | Tests | API clé |
|-------|--------|--------|-------|---------|
| `core` (confluo-core) | ✅ | aebf40b | 24 ✓ | `Provider`, `ChatChunk`, `ProviderError`, `Router`, `Secret`, redaction |
| `providers` (confluo-providers) | ✅ | ae09995 | 27 ✓ | `ProviderConfig`, `ProviderKind`, `build_provider`, OpenAiCompat, Anthropic, Ollama |
| `store` (confluo-store) | ✅ | 006b600 | 14 ✓ | `Store::open/open_in_memory`, conversations tree, `SecretStore`, `build_router`, `seed_defaults` |
| `server` (confluo-server) | 🚧❌ | — | 0 | 10 erreurs : streaming, auth, response building (à corriger) |
| `cli` (confluo-cli) | 🚧❌ | — | 0 | Compile mais dépend de server (en cours) |
| `app` (frontend) | ❌ | — | 0 | React 18 (devrait être 19), npm install jamais abouti, 30 fichiers incomplets |
| `app/src-tauri` | ❌ | — | — | Pas créé encore (Phase 2) |

---

## Contrats figés

### ProviderConfig et build_provider (providers/src/config.rs)

```rust
pub struct ProviderConfig {
    pub id: String,
    pub kind: ProviderKind,  // openai | anthropic | ollama | openai_compatible
    pub name: String,
    pub base_url: Option<String>,  // OpenAI, Anthropic, OpenAI-compatible, Ollama
    pub headers: BTreeMap<String, String>,
    pub local: bool,  // true si LocalServer, false si Cloud
    pub enabled: bool,
    pub position: i32,
}

pub async fn build_provider(
    cfg: &ProviderConfig,
    secrets: &dyn SecretStore,
) -> Result<Arc<dyn Provider>, ProviderError>
```

Clés du keyring : `provider:<id>` pour API keys, `server:token` pour token serveur.

### Trait Provider (core/src/provider.rs)

```rust
pub trait Provider: Send + Sync {
    async fn list_models(&self) -> Result<Vec<ModelInfo>>;
    async fn chat(&self, req: &ChatRequest) -> Result<ChatResponse>;
    async fn chat_stream(&self, req: &ChatRequest) -> Result<ChatStream>;
    async fn embeddings(&self, req: &EmbeddingsRequest) -> Result<EmbeddingsResponse>;
    fn capabilities(&self) -> Capabilities;
}

pub type ChatStream = Pin<Box<dyn Stream<Item = Result<ChatChunk>> + Send>>;
```

Format interne unifié : `ChatRequest` → `ChatChunk` (stream) ou `ChatResponse` (non-stream).

### Schéma SQLite (store/migrations/*.sql)

- `settings(key PK text, value json)`
- `providers(id PK text, config_json, position int, created_at, updated_at)`
- `aliases(name PK text, targets_json array)`
- `conversations(id uuid PK, title, model NULL, pinned bool, tags_json, created_at, updated_at, active_leaf_id NULL)`
- `messages(id uuid PK, conversation_id FK, parent_id NULL, role, content_json Vec<ContentBlock>, model NULL, status enum, error_json NULL, usage_json NULL, created_at)`

### Contrat IPC figé (app/src/lib/contract.ts)

**Commandes** (invoke) :
- `create_conversation({ model?: string })`
- `send_message({ id, text, images?, model? })`
- `list_conversations({ query?: string })`
- `get_conversation({ id })`
- `rename_conversation({ id, title })`
- `set_pinned_conversation({ id, pinned })`
- `delete_conversation({ id })`
- `set_conversation_tags({ id, tags })`
- `export_conversation({ id, format: 'markdown'|'json' })`
- `list_providers()`
- `add_provider({ config })`
- `test_provider({ id })`
- `remove_provider({ id })`
- `set_provider_key({ id, value })`
- `get_appearance_settings()`
- `set_appearance_settings({ ... })`
- `get_server_settings()`
- `set_server_settings({ ... })`
- `get_server_status()`
- `get_models()`
- `regenerate_server_token()`
- `stop_generation()`

**Événements** (listen) :
- `chat:chunk { event: ChatChunkEvent }`
- `chat:done { event: ChatDoneEvent }`
- `chat:title { event: ChatTitleEvent }`
- `appearance:changed { theme: Theme, ... }`
- `providers:changed {}`

Types TypeScript : `ChatChunk`, `ContentBlock` (text | image_url | tool_use | tool_result | thinking), `Role`, `ProviderKind`, `ModelCapabilities`, etc.

---

## Plan restant détaillé et ordonné

### Phase 1 restante (MVP)

#### 1. Réécriture server (axum gateway) — **EN COURS**

**Fichier** : `server/src/server.rs` (remplacement complet)

**Spécifications** (voir brief complet en `tmp_rovodev_brief_backend.txt`) :
- `ServerConfig { bind: SocketAddr, token: Option<Secret>, cors_origins: Vec<String>, max_body_bytes: u64, log_prompts: bool }`
- `app(state: ServerState) -> axum::Router` + `serve(cfg, router, sink, shutdown) -> Result<ServerHandle>`
- Endpoints :
  - `GET /health` (sans auth)
  - `GET /v1/models` (format OpenAI list, source/modèle + alias)
  - `POST /v1/chat/completions` (stream + non-stream, tools, wire OpenAI → ChatRequest → wire OpenAI)
  - `POST /v1/embeddings`
- **Middleware** : Bearer auth (optionnelle), constante en temps, refuser non-loopback sans token
- **Erreurs** : Format OpenAI
- **Tests** : intégration avec faux provider, non-stream, stream complet, tool call streamé, alias, model_not_found, 401/OK, 413, fallback

**Critère terminé** : `cargo build -p confluo-server`, `cargo clippy -p confluo-server -- -D warnings`, `cargo test -p confluo-server` passent.

#### 2. Réécriture CLI (clap) — Suit server

**Fichier** : `cli/src/main.rs` (remplacement complet)

**Sous-commandes** (voir brief en `tmp_rovodev_brief_backend.txt`) :
- `serve [--port] [--bind]` → store + keyring + bootstrap + server ; Ctrl+C gracieux
- `models` → liste source/modèle, type, badges
- `chat <model> [prompt]` → streaming stdout, stdin si absent
- `providers {list|add|remove|test}` → gestion
- `alias {list|set|rm}` → alias
- `token {show-status|regenerate}` → token serveur

**Critère terminé** : `cargo build -p confluo-cli`, `cargo test -p confluo-cli`, `confluo serve` lance le serveur sans erreur.

#### 3. Frontend React (app/) — Suit server+CLI opérationnels

**Fichiers** : Réécriture `app/package.json`, `app/vite.config.ts`, `app/tsconfig.json`, tous fichiers `app/src/**` sauf `app/src/lib/contract.ts`.

**Stack** : npm, Vite, React 19, TS strict, Tailwind v4, shadcn/ui (local), Zustand, TanStack Query, react-markdown+gfm+KaTeX, highlight.js, cmdk, i18n (fr/en).

**Écrans Phase 1** :
- **Sidebar** : nouvelle conv, recherche FTS (debounce), épinglées+récentes, menu renommer/épingler/exporter/supprimer
- **Chat** : Markdown GFM+KaTeX, blocs code copyable, bloc Réflexion repliable, cartes tool_use/tool_result, erreurs lisibles, arbre (< 2/3 >, régénérer, copier)
- **Streaming** : tampon deltas → requestAnimationFrame, auto-scroll, Stop/Échap
- **Composer** : textarea auto-hauteur, sélecteur modèle intégré (popover, search, groupes Cloud/Local, badges)
- **Onboarding** : si aucun modèle
- **Réglages** (dialog) : Providers (edit/test), Apparence (thème, accent, polices, densité), Serveur (URL, port, token)
- **Palette Ctrl+K** : nouvelle conv, recherche, changer modèle, réglages, basculer thème
- **Thème** : tokens CSS, sombre défaut, accent #f2622e

**Couche IPC** : `src/lib/api.ts` (invoke/listen typés) + mock backend en mémoire `src/lib/mock.ts` (hors Tauri : window.__TAURI_INTERNALS__ absent).

**Tests** : Vitest, rendu Markdown, utilitaires arbre, tampon streaming, mock api.

**Critère terminé** : `npm --prefix app run build`, `npm --prefix app run lint`, `npm --prefix app run typecheck`, `npm --prefix app run test` passent ; lancement en `npm --prefix app run dev` ; vérif visuelle fonctionnelle.

#### 4. Tauri sidecar app/src-tauri

**Fichier** : À créer (Tauri 2 config, capabilities minimales)

**Rôle** : Wrapper Tauri autour du frontend, intégration avec le serveur local via IPC.

**Critère terminé** : `npm --prefix app run tauri dev` lance l'app ; `npm --prefix app run tauri build` produit un installeur MSI/NSIS sans erreur.

#### 5. Vérification visuelle et commit Phase 1

- Lancer server + app ensemble
- Tester : conversation, streaming, changement modèle, recherche, alias, réglages
- Si tout fonctionne : `git commit -m "feat: Phase 1 MVP (server, cli, frontend, app)" --co-authored-by="..."`

---

### Phases 2-4 (résumé d'après PROMPT.md)

- **Phase 2** : llama.cpp sidecar, gestionnaire GGUF (Hugging Face), import Ollama, détection GPU/CPU/RAM, Gemini+OpenRouter
- **Phase 3** : Client MCP complet (stdio+HTTP), Projects, Artifacts (iframe sandboxée), pièces jointes, arbre versions, comparaison côte à côte, vision locale
- **Phase 4** : RAG local, whisper.cpp, exécution code en sandbox, API Ollama-compatible, Azure/Bedrock/Vertex, updater signé, mode privacy

---

## Procédure de reprise pas à pas

### 1. Vérifier l'état actuel

```powershell
$ErrorActionPreference='Continue'
cd C:\Users\The Konqueror\Documents\projets\Lavaley-cli\confluo

# État git
git status
git log --oneline -n 5

# Tests crates vertes
cmd /c "cargo test --workspace --lib 2>&1" | Select-Object -Last 50

# Erreurs compilation server
cmd /c "cargo build -p confluo-server 2>&1" | Select-Object -Last 100
```

### 2. Reprendre une crate à moitié faite

**Si server/cli sont bloquants** :
1. Lire le brief correspondant : `type tmp_rovodev_brief_backend.txt`
2. Lire le skill d'architecture : `.claude/skills/hub-openai-gateway/SKILL.md` (server), ou `.claude/skills/hub-provider-adapter/SKILL.md` (providers)
3. Réécrire le fichier .rs complet (ne pas patcher ligne par ligne)
4. Après chaque changement : `cargo fmt -p <crate>`, `cargo clippy -p <crate> -- -D warnings`, `cargo test -p <crate>`
5. Committer : `git -c user.name="Confluo Dev" -c user.email="dev@confluo.local" commit -m "feat(server): .."`

**Si app frontend bloque** :
1. Lire `.claude/skills/hub-chat-ui/SKILL.md`
2. `cd app && npm install` (sinon npm link @tauri-apps/api si déjà installé dans sibling)
3. Réécrire composants React par étape (Sidebar → Chat → Composer → Réglages)
4. `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build`

### 3. Format des briefs (spécifications complètes conservées)

Les 4 fichiers `tmp_rovodev_brief_*.txt` contiennent les spécifications détaillées et RESTENT VALABLES comme source de vérité pour chaque tâche :
- `tmp_rovodev_brief_common.txt` : contexte, règles, versions crates
- `tmp_rovodev_brief_providers.txt` : adapter OpenAI-compat, Anthropic, Ollama (TÂCHE A)
- `tmp_rovodev_brief_backend.txt` : store, server, cli (TÂCHE B, EN COURS)
- `tmp_rovodev_brief_frontend.txt` : app React (TÂCHE C)

---

## Journal (Append-Only)

**Protocole** : L'agent principal ajoute une entrée à chaque étape terminée ou échouée. JAMAIS réécrire les entrées passées. Format : `- [AAAA-MM-JJ HH:MM] <étape> — <résultat> — <prochaine action>`.

- [2026-12-14 12:00] **Cadrage initial** — Réponses utilisateur : fichiers complets, dépôt local, clients test (free-pi-cli, rovodev), GPU détection auto, apparence sombre+accent, sous-agents backend/frontend — **Phase 1 lancée**

- [2026-12-14 12:15] **Init dépôt et workspace** — Git init, Cargo.toml workspace, core/providers/store/server/cli/app créés — **Prêt pour sous-agents**

- [2026-12-14 12:30] **Commit core (confluo-core)** — 24 tests (messages, chunks, errors, models, provider trait, router, secrets, redaction), aebf40b — **Vert, prêt pour providers**

- [2026-12-14 12:45] **Commit providers (confluo-providers)** — 27 tests (OpenAI, Anthropic, Ollama, OpenAI-compat, SSE/NDJSON, wiremock contracts), ae09995 — **Vert, prêt pour store**

- [2026-12-14 13:00] **Commit store (confluo-store)** — 14 tests (arbre messages, FTS5, secrets keyring, settings, bootstrap, Ollama default), 006b600 — **Vert, Phase 1 core prêt**

- [2026-12-14 13:30] **Tentative sous-agents parallèles** — 3 agents lancés (store, server, cli, frontend) simultanément. ÉCHEC : server/cli = 10 erreurs, app = npm install timeout, dépassement itérations — **Leçon : agent principal écrit crate par crate, moins d'itérations, code compilable**

- [2026-12-14 12:50] **Réécriture store par agent principal** — Contrat IPC figé, Store::open, arbre complet, FTS5, secrets keyring, bootstrap::build_router/reload_router/seed_defaults avec Ollama par défaut, 14 tests — **006b600 vert**

- [2026-12-14 12:55] **En cours : réécriture server** — axum gateway, 10 erreurs de compilation dues à code incomplet du sous-agent. À corriger : streaming Body, auth, response building, error handling. Brief complet en tmp_rovodev_brief_backend.txt — **À faire : corriger tous les types, tester, puis CLI**

- [2026-12-14 12:58] **Rédaction HANDOFF.md** — État complet restauré, briefs conservés, Phase 1 restante détaillée (server→cli→app→src-tauri→vérif), pièges environment, procédure reprise — **Prêt pour agent suivant**

---

**Fin du rapport. À relire en cas d'interruption.**
- [2026-12-14 13:05] server réécrit (agent principal) : server/src/{lib.rs (ServerConfig, ServerError, serve -> ServerHandle{addr, base_url, shutdown}), app.rs (routes /, /health, /v1/models, /v1/chat/completions stream+non-stream, /v1/embeddings ; auth Bearer ct_eq ; CORS AllowOrigin::list ; DefaultBodyLimit ; SSE keep-alive 15 s ; Recorder cancelled au drop), wire.rs (parse_chat, completion_json, chunk_json, error_json + tests), sink.rs (RequestSink, RequestLog, NoopSink)} — compilation clippy en cours — ensuite : tests d'intégration server/tests/gateway.rs (faux provider, port 0, reqwest), puis cli.
- [2026-12-14 13:05] Correction : la remarque du rapport initial sur edition 2024 est fausse (edition 2024 valide depuis Rust 1.85) — rien à changer.
- [2026-12-14 13:10] server ✅ commit fc573ce — 11 tests (3 unit wire + 8 intégration gateway : non-stream, stream+usage+[DONE], tool call streamé, alias+fallback, erreurs format OpenAI dont erreur en cours de flux, auth token, 413, bind non-loopback refusé, port occupé) — ensuite : réécrire cli (serve, models, chat, providers, alias, token) en s'appuyant sur confluo_store::{Store, KeyringSecretStore, build_router, default_data_dir} et confluo_server::serve.

- 2026-12-14 13:20 — **cli** terminée (7e2fffe) : serve/models/chat/providers/alias/token ; clippy -D warnings OK, 2 tests. E2E réel : /health OK, /v1/models vide (Ollama non lancé sur la machine). Note : accents mal affichés en console PowerShell redirigée (encodage UTF-8 console, cosmétique). Prochaine étape : frontend app/.

- 2026-12-14 14:16 — **frontend app/** terminé (c57369f) : Vite 8 + React 19.3 + TS 6 strict + Tailwind 4.3, Radix, Zustand, TanStack Query, react-markdown 10 (GFM, KaTeX + normalisation \[ \] \( \) $$, highlight.js, mermaid à la demande, pas de HTML brut, pas d'images distantes), i18n fr/en typé, 8 polices @fontsource locales. Écrans : barre latérale (recherche, épinglées, renommer/exporter/supprimer), chat (Réflexion repliable + durée, outils, erreurs, branches 2/3, régénérer, éditer, Stop/Échap, auto-scroll), sélecteur de modèle (Local/Cloud, badges, blocage en mode confidentialité), onboarding, réglages (Général, Providers + 14 préréglages, Apparence en direct, Serveur local + jeton affiché une fois, Confidentialité), palette Ctrl+K. Hors Tauri : backend simulé (src/lib/mock.ts), `?demo` et `?demo&settings=<onglet>` pour captures. Vérifs : lint 0, typecheck 0, 30 tests Vitest, build OK ; captures Edge headless validées. npm install ~9 min (prévoir l'arrière-plan). Prochaine étape : app/src-tauri.

- 2026-12-14 15:14 — **app/src-tauri** terminé (41efa21) : crate confluo-desktop (tauri 2.11.6, plugins single-instance + opener), 20 commandes du contrat (state.rs testable sans Tauri, commands.rs minces), génération streamée (chat.rs : ContentBuilder, historique sans thinking, sauvegarde partielle /800 ms, annulation CancellationToken, chat:done), titre auto, serveur intégré redémarré à chaud si réglages serveur changent, fermeture = masquer (quitter via barre système), CSP stricte, capabilities core:default + opener:default, icônes générées depuis app/app-icon.svg. Vérifs : clippy -D warnings 0, 3 tests Rust, tauri dev OK : fenêtre ouverte, serveur 127.0.0.1:11500/v1 actif, réglages d'apparence persistés. Notes : 1re compilation Tauri ~6 min ; captures d'écran : SetProcessDPIAware requis ; npm @tauri-apps/* à aligner sur les crates (2.11 / 2.5). Remote GitHub absent (gh non installé). Prochaine étape : tests réels free-pi-cli / rovodev + push GitHub.

### 2026-12-14 17:00 — Thèmes, animations, Contexte, Intégrations (OK)
- Palettes multi-tons (graphite, minuit, foret, sable, prune, oled) × sombre/clair via `data-palette` ; tons `--tone-2/--tone-3` ; réglages `appearance.palette` / `appearance.animations` (store Rust + contrat TS).
- Animations CSS (`data-motion`) : dialogues/menus/popovers (entrée+sortie Radix), messages et conversations (fade-up), boutons (pression), transition de thème, onglets ; coupées si réglage off ou prefers-reduced-motion.
- Panneau Contexte (Ctrl+I, bouton jauge dans l'en-tête) : `lib/context.ts` (estimation ~4 car./jeton recalée sur usage.input_tokens), barre segmentée, compteurs animés, Espace libre, Réflexion différée.
- Onglet Intégrations : free-pi/pi auto-configurés (commande `configure_integration`, `~/.<client>/agent/models.json`, .bak), extraits claw / curl / SDK, Rovo Dev non pris en charge.
- Vérifs : fmt, clippy -D warnings, 5 tests desktop + 14 store, typecheck, lint, 34 tests Vitest. Commits a9553bf, 41ebd22.
- Incident : disque plein (os error 112) → suppression de target/debug/incremental ; utiliser CARGO_INCREMENTAL=0.
- [2026-12-17 14:20] **Onglet Modèles HF** (90db76f) : `HfModels.tsx` (recherche Hub, fichiers GGUF par quantization, téléchargement via source Ollama, progression `pull:progress`/`pull:done`, annulation), contrat/api/mock étendus, i18n fr/en, 2 tests Vitest. Vérifs : typecheck, lint, 50 tests, build OK.
- [2026-12-17 14:30] **Import des sessions** (commit suivant) : `app/src-tauri/src/sessions.rs` (parseurs JSONL pi/free-pi et session_context.json Rovo, scan `~/.free-pi/agent/sessions`, `~/.pi/agent/sessions`, `~/.rovodev/sessions`, import idempotent via tag `import:<source>:<id>`), commandes `list_importable_sessions`/`import_session`, dialogue `ImportSessionsDialog` (bouton Historique dans la barre latérale), contrat/api/mock/i18n, 3 tests Rust + 1 test Vitest. Vérifs : cargo test -p confluo-desktop (17), clippy -D warnings, fmt, typecheck, lint, 50 tests Vitest, build OK.
- Reste de la liste utilisateur : dictée + mode vocal, MCP client (Ghidra/IDA…) + serveur MCP exposé, mode Code (terminal/agent) avec bascule Chat/Code, e-mail de profil.
- [2026-12-17 14:45] **Mode Code** (commit suivant) : `app/src-tauri/src/code.rs` (boucle d'agent jusqu'à 24 étapes via `router.chat_stream` + outils `list_dir`, `read_file`, `write_file`, `run_command` ; chemins confinés au dossier de travail ; approbations Allow/Always/Deny par oneshot, toujours par dossier+outil ; commandes en `cmd /C`/`sh -c` avec timeout 120 s et sortie tronquée ; arrêt par CancellationToken), commandes `code_send`/`code_approve`/`code_stop`, événement `code:approval`, `CodeRuntime` dans `AppState`, feature tokio `process`. Frontend : bascule Chat/Code dans la barre latérale (`mode` dans le store), `CodeView.tsx` (dossier de travail mémorisé par conversation via tag `ws:`, sélecteur de modèle, transcript réutilisant `MessageItem`, messages d'étapes en streaming, cartes d'approbation, Stop), contrat/api/mock/i18n, 7 tests Rust + 1 test Vitest. Vérifs : cargo test --workspace, clippy -D warnings, fmt --check, typecheck, lint, 51 tests Vitest, build OK. Non vérifié : lancement Tauri réel (compilation ~6 min, disque à surveiller).
- Reste de la liste utilisateur : dictée + mode vocal, MCP client (Ghidra/IDA…) + serveur MCP exposé, e-mail de profil.
- [2026-12-17 15:10] **MCP (client + serveur)** (commit suivant) : `app/src-tauri/src/mcp.rs` — client MCP stdio (JSON-RPC 2.0 par lignes, spawn `cmd /C` en repli Windows, handshake initialize/initialized, tools/list paginé, tools/call timeout 180 s) et HTTP streamable (POST JSON-RPC, réponses JSON ou SSE, Mcp-Session-Id), `McpManager` (configs persistées dans `<data_dir>/mcp_servers.json`, import `claude_desktop_config.json` clé mcpServers, validation stricte, connexion au démarrage, arrêt propre via `AppState::shutdown`). Outils exposés à l'agent du **mode Code** sous `mcp__<serveur>__<outil>` (≤ 64 car., sanitizés), approbation Allow/Always/Deny comme les autres outils. Commandes `mcp_list_servers`/`mcp_save_server`/`mcp_delete_server`/`mcp_import_config`/`mcp_refresh`. UI : onglet Réglages → MCP (`McpTab.tsx` : liste + état + outils, ajout stdio/HTTP, import JSON, extrait Confluo MCP). Serveur MCP exposé par Confluo : `confluo mcp` (nouveau module `cli/src/mcp.rs`, stdio JSON-RPC, outils `list_models`, `chat`, `list_conversations`, `get_conversation`), testé en réel (initialize/tools/list/list_models/get_conversation). Vérifs : cargo test --workspace (dont 8 tests MCP desktop + 1 test roundtrip avec faux serveur Node, 2 tests CLI), clippy -D warnings, fmt --check, typecheck, lint, 53 tests Vitest, build OK. Note : les outils MCP ne sont branchés que dans l'agent du mode Code, pas dans le chat simple.
- Reste de la liste utilisateur : dictée + mode vocal, e-mail de profil. Vérification visuelle de l'app Tauri réelle à refaire après ces ajouts.
- [2026-12-17 15:50] **MCP réel + Voix + profil** (commit suivant) : test ignoré `mcp::tests::real_npx_filesystem_server_roundtrip` exécuté (`--ignored`) contre le vrai serveur MCP officiel `@modelcontextprotocol/server-filesystem` via npx : connexion stdio (repli cmd /C), tools/list, `list_directory` et `read_text_file` OK, arrêt propre (~3 s). Ghidra/IDA absents de la machine : non testés directement. Voix : `store::VoiceSettings` + `AppSettings.voice`/`profile_email` (défauts, validation, migration douce par serde default) ; `app/src-tauri/src/voice.rs` (décodage base64 maison, validation audio ≤ 25 Mo, multipart Whisper construit à la main, transcription via fournisseur OpenAI/OpenAI-compatible, clé keyring) + commande `transcribe_audio` ; `lib/voice.ts` (MediaRecorder + base64, SpeechSynthesis, `useVoices`) ; bouton micro dans le composer (enregistrement + transcription → texte), bouton lecture automatique dans l'en-tête du chat, onglet Réglages → Voix (lecture, voix, débit, fournisseur/modèle de dictée, langue, test), champ e-mail de profil dans Général. Vérifs : cargo test --workspace (35 desktop dont 4 voix, 14 store…), clippy -D warnings, fmt --check, typecheck, lint, 57 tests Vitest, build OK. Non vérifié : micro/TTS réels dans WebView2 (jsdom sans MediaRecorder/speechSynthesis).
- Reste : rien de bloquant dans la liste utilisateur ; vérif visuelle navigateur (agent-browser absent) et test micro/TTS réels à faire dans l'app.
- [2026-12-17 18:40] **Palettes personnalisées + 6 palettes prédéfinies** : `store::CustomPalette` (1–3 couleurs hex, id `custom-<slug>`, nom ≤ 48, max 24, validés), `AppearanceSettings.customPalettes` (serde default → migration douce), `lib/appearance.ts` (conversion hex/HSL, `deriveCustomPalette` fonds/surfaces/texte dérivés de la 1re couleur + tons 2/3 choisis ou par rotation, tons ajustés pour le contraste clair/sombre, `applyAppearance` pose les jetons en ligne pour une palette perso et les retire pour une prédéfinie), `CustomPalettes.tsx` (création/édition, ajout/retrait de couleurs, aperçu en direct appliqué à toute l'UI pendant l'édition, sauvegarde/annulation/suppression), palettes brume/porcelaine/ambre/ocean/cerise/aurore (CSS + i18n), validation mock. Vérifs : typecheck, lint, 71 tests Vitest (dont 8 appearance + 4 CustomPalettes), build, `cargo fmt --check`, clippy workspace `-D warnings`, `cargo test --workspace` (15 store dont custom_palettes_validation). Captures Edge headless : onglet Apparence rend 12 palettes + section Palettes personnalisées (look_at_image indisponible : compte Freepi non éligible).
- Reste : vérification visuelle de l'app Tauri réelle, test micro/TTS réels dans WebView2, refonte visuelle du mode Code si nécessaire.
- [2026-12-17 19:15] **Mode Code façon Claude Desktop** : `CodeTranscript.tsx` (`buildCodeItems` regroupe appels d'outils et résultats en étapes, réflexion animée repliable avec durée, texte streamé avec curseur, étapes repliables — ouvertes pendant l'exécution, repliées à la fin, détail entrée/résultat par étape, badge `+N lignes` pour write_file, libellés lecture/écriture/commande/MCP, erreurs/annulation), indicateur d'activité (halo pulsé, points animés, chronomètre + jetons estimés), CSS `cf-shimmer-text`/`cf-dots`/`cf-ping` (coupés si animations off). `CodeView.tsx` : fil d'Ariane dossier de travail / titre de tâche, badge Code, état vide en cartes, bouton Revenir en bas, largeur de zone confortable. `Sidebar.tsx` : en mode Code, Nouvelle session + Personnalisation (ouvre Apparence), libellé Sessions récentes, recherche dédiée, bouton d'import masqué (sessions chat). `Composer.tsx` : halo de focus animé. i18n fr/en (`code.*`). Vérifs : typecheck, lint, 75 tests Vitest (dont 3 CodeTranscript : regroupement, rendu des étapes, activité), build OK. Non fait : tâches planifiées (pas de planificateur dans l'app), vérification visuelle Tauri réelle.
- [2026-12-17 20:05] **Lot A1–A3 (branche feat/v2-lots)** — A1 : `normalize_base_url` par format (OpenAI/OpenAI-compatible : /v1 unique, free-pi ajouté si absent, suffixes d'endpoint retirés, doublons fusionnés ; Anthropic : sans /v1 ; Ollama : sans /api), `http::join` sans répétition de segment, préréglage free-pi, `test_provider` renvoie la liste des modèles. A2 : streaming cloud — en-tête `Accept`, nouvel essai sans `stream_options` si 400, réponse JSON complète rejouée en chunks (OpenAI-compat + Anthropic). A3 : clés i18n `code.writing/download/downloadAs/downloaded` manquantes (le bouton affichait `code.download`), nom par défaut `script.<ext>` pour les scripts, commande Tauri `save_download` (écrit dans Téléchargements, webview) utilisée par `downloadText`. Vérifs : cargo test workspace (providers 18+17 dont 3 nouveaux tests de contrat), clippy -D warnings, fmt, typecheck, lint, 77 tests Vitest (dont 2 téléchargement), build à refaire.
- [2026-12-17 22:20] **Lot A4–A5** — A4 : `lib/docText.ts` (ZIP maison, docx XML, PDF FlateDecode + opérateurs Tj/TJ, tableurs xlsx/xls/xlsm/ods via SheetJS chargé à la demande, texte UTF-8/UTF-16/Windows-1252), `attachments.ts` branche les documents (limite 12 Mo) et signale `unsupported`, notice du composer nommant chaque fichier ignoré + raison. A5 : TTS Windows SAPI (`voice.rs` : `tts_list_voices`/`tts_speak`/`tts_stop`, PowerShell + System.Speech, voix/débit par variables d'env) utilisé par `lib/voice.ts` en Tauri (repli SpeechSynthesis), test de voix avec message d'erreur ; dictée locale par défaut `transcribeSource: "local"` (VoiceSettings + validation store), `lib/whisper.ts` (transformers.js 4.3.2, Xenova/whisper-base q8 wasm, cache navigateur, store observable phase/progression/fichier/erreur, décodage WebAudio → mono 16 kHz), téléchargement en arrière-plan au lancement (main.tsx) et à la première dictée (composer, progression affichée), VoiceTab (source, statut, barre de progression, télécharger/réessayer), CSP Tauri élargie (wasm-unsafe-eval, worker-src blob:, connect-src Hugging Face). Vérifs : cargo fmt/clippy/tests workspace (43 desktop dont 2 TTS), typecheck, lint, 86 tests Vitest (documents xlsx/xls/csv-1252/docx/pdf, whisper, VoiceTab), build Vite OK (chunks xlsx/transformers en lazy). Non vérifié : téléchargement réel du modèle Whisper et lecture SAPI dans WebView2.
- [2026-12-18 09:00] **Lot B — Modèles (branche feat/v2-lots)** : `hub.rs` étendu (Hugging Face + ModelScope : recherche, arborescence, GGUF découpés regroupés avec `parts`, `search_source`/`files_source` unifiés ; modèles Ollama installés `/api/tags` ; scan des dossiers LM Studio). Nouveau `downloads.rs` : moteur de téléchargement direct avec `Range` (reprise d'un `.part`, pause, annulation, `hub:progress`, finalisation vers `<data>/hub/owner--repo--fichier.gguf`, import automatique dans le moteur local + `sync_local_provider`), 4 tests (dont serveur local : reprise et annulation). Commandes `hub_search`/`hub_files`/`ollama_installed`/`lmstudio_scan`/`hub_downloads`/`hub_download`/`hub_download_pause`/`hub_download_resume`/`hub_download_cancel`/`hub_download_remove` ; plugin `tauri-plugin-dialog` (sélecteurs natifs fichier/dossier). Frontend : `ModelsTab.tsx` (sous-onglets Hubs / Ollama / LM Studio / Import local), `HubsPanel.tsx` (source HF/ModelScope, tailles, parties, progression, pause/reprise/annuler/charger), `OllamaModels.tsx` (installés + pull avec pause/reprise), `LmStudioModels.tsx` (scan + import d'un dossier au choix), `LocalModels.tsx` (boutons Parcourir fichier/dossier), `lib/picker.ts`, contrat/api/mock/i18n fr+en, 3 nouveaux tests Vitest. Vérifs : cargo fmt --check, clippy workspace -D warnings, cargo test --workspace (49 desktop), typecheck, lint, 89 tests Vitest (22 fichiers), build Vite OK. Non vérifié : téléchargement réseau réel et sélecteurs natifs dans l'app Tauri.
- [2026-12-18 10:10] **Lot C — MCP (branche feat/v2-lots)** : `McpTab.tsx` réorganisé en trois sections (Installés avec compteur, Catalogue, Ajout manuel) ; explication, assistant pas à pas (5 étapes) et exemple prêt à l'emploi (`filesystem`, bouton « Remplir le formulaire ») ; par serveur : état Connecté/Erreur/Non connecté, dernière erreur encadrée, bouton Tester (reconnexion + rapport nombre d'outils), liste d'outils repliable avec descriptions. Nouveau `lib/mcpCatalog.ts` : 8 serveurs prêts (filesystem, git, fetch, memory, sequential-thinking, sqlite, playwright, github) avec champs requis (dossier, dépôt, base, jeton masqué), catégories et installation en un clic (enregistre, se connecte et teste). i18n fr/en. Vérifs : typecheck, lint, 91 tests Vitest (dont 4 McpTab), build à refaire. Backend inchangé (`mcp_refresh` servait déjà de test).
- [2026-12-18 11:15] **Lot D — Intégrations (branche feat/v2-lots)** : `lib/integrations.ts` (registre modulaire : 8 entrées — free-pi-cli, pi, Rovo Dev, Claw Code, opencode, Continue, Cline, SDK — catégories agents CLI / clients MCP / API OpenAI, extraits générés par `buildSnippets`, fournisseurs personnalisés persistés en localStorage sans clé API), `IntegrationsTab.tsx` réécrit (recherche, filtres par catégorie, une carte par fournisseur avec badges d'état, bouton Tester, formulaire « Fournisseur personnalisé » avec clé éphémère). Backend : `integrations::test` (contrôles config/provider/models, 1 test) + commandes `test_integration` (dont Rovo : acli/mcp/quota) et `test_openai_endpoint` (GET {base}/models, timeout 6 s). Contrat/api/mock/i18n fr+en, 4 tests Vitest. Vérifs : cargo fmt, clippy -D warnings, cargo test --workspace (50 desktop), typecheck, lint, 95 tests Vitest (23 fichiers), build Vite OK. Non vérifié : appels réseau réels des endpoints.
- [2026-12-18 12:30] **Lot E — Contexte du mode Code (branche feat/v2-lots)** : nouveau module `app/src-tauri/src/context.rs` (racine Git + branche via `.git/HEAD`, y compris worktree `gitdir:`, fichiers d'instructions AGENTS.md/CLAUDE.md/.confluo/instructions.md/.cursorrules/.github/copilot-instructions.md, fichiers inclus avec taille et jetons estimés, chemins confinés au dossier, bloc « Project context » injecté dans le prompt système — 64 Ko max par fichier, budget 48 k caractères, 2 tests). `code.rs` : `ApprovalLevel` strict/standard/trusted (strict = accord pour lire/lister aussi, trusted = écriture libre, commandes et MCP toujours soumis à accord), `CodeTurn.context_block`, `system_prompt(workspace, context_block)`. Commandes `code_context(workspace, files)` (contexte + serveurs MCP actifs/outils) et `code_send` étendu (`contextFiles`, `approvalLevel` optionnels). Frontend : `CodeContextPanel.tsx` (dossier + état, branche Git, niveau d'autorisation segmenté avec explications, modèle, barre d'occupation de la fenêtre en jetons avec détail conversation / contexte projet / espace libre, instructions projet, fichiers inclus ajout/retrait avec « introuvable », outils MCP actifs), panneau latéral droit repliable dans `CodeView.tsx` (bouton d'en-tête, état et fichiers inclus persistés par dossier en localStorage, niveau persisté globalement), envoi des fichiers + niveau à `code_send`. Contrat/api/mock/i18n fr+en, 2 tests Vitest. Vérifs : cargo fmt, clippy -D warnings, cargo test --workspace (52 desktop), typecheck, lint, 97 tests Vitest (24 fichiers), build Vite OK. Non vérifié : app Tauri réelle.
- [2026-12-18 13:45] **Lot F — UI/UX (branche feat/v2-lots)** : contrastes AA — jetons `--c-faint` éclaircis en thème sombre et assombris en thème clair sur les 12 palettes (graphite + 11), y compris `--hl-comment` ; infobulles CSS légères (`[data-tip]` / `[data-tip-below]`, animation conditionnée à `data-motion="on"`, masquées sinon) appliquées aux boutons d'icônes de l'en-tête chat/code, barre latérale et composer. Curseurs supprimés : nouveau composant `ui/number-stepper.tsx` (− / +, saisie clavier avec Entrée/Échap/flèches, préréglages, unité px/×) utilisé pour la taille de police (préréglages 12/14/16/18 px) et le débit vocal (0,75×/1×/1,5×). Polices personnalisées : module Rust `fonts.rs` (lecture woff2/woff/ttf/otf ≤ 1,5 Mo, encodage base64 maison, 2 tests) + commande `read_font_file`, `lib/customFonts.ts` (stockage local, enregistrement FontFace au démarrage, pile CSS `custom:<id>` prise en compte par `applyAppearance`), UI dans Apparence (importer pour l'interface ou le code, liste avec taille, utiliser/supprimer, option dans les sélecteurs de polices). Contrat/api/mock/i18n fr+en, tests NumberStepper + customFonts. Vérifs : cargo fmt, clippy -D warnings, cargo test --workspace (54 desktop), typecheck, lint, 102 tests Vitest (26 fichiers), build Vite OK. Non vérifié : rendu réel des polices importées et des infobulles dans l'app Tauri.
- [2026-12-18 14:20] **Vérification réelle (branche feat/v2-lots)** : `npx tauri build --debug --no-bundle` OK (2 m 34 s, binaire `target/debug/confluo-desktop.exe`) après alignement de `@tauri-apps/plugin-dialog` sur le crate (`^2.7.3` au lieu de `^2.9.0`, sinon le CLI Tauri refuse de builder). Lancement réel : fenêtre ouverte, logs « Confluo démarré » + « serveur local compatible OpenAI démarré » sur 127.0.0.1:11500, `GET /v1/models` → HTTP 200 avec les modèles configurés (dont un modèle local), aucune erreur au démarrage. Pages web `?demo&settings=<onglet>` rendues dans Edge headless (models, mcp, integrations, appearance, voice) : nouveaux onglets et sections présents, 0 `input[type=range]` restant. Non fait : inspection visuelle par look_at_image (indisponible), téléchargements réseau réels (Whisper/GGUF) et sélecteurs natifs dans WebView2.
- [2026-12-18 14:40] **Nettoyage disque** (à la demande) : suppression de `target/` (24 Go d'artefacts Cargo/Tauri, reconstruits au prochain build), des profils Edge headless et dossiers de test `confluo-*` du dossier Temp, des logs/temporaires /tmp, de `app/dist`, `app/node_modules/.vite`, du cache npm (`npm cache clean --force`), de `Confluo-test.exe` (40 Mo, ignoré), `tmp_rovodev_*`, `app/src-tauri/gen` et du dossier `node_modules` vide à la racine. Espace libre : 12 Go → 39 Go. Conservés : code source, `.git`, `app/node_modules`, registre Cargo, données utilisateur (`%LOCALAPPDATA%/Lavaley/Confluo/data`).
- [2026-12-18 16:00] **Audit réel dans le navigateur + correctifs AA** : script `app/scripts/ui-audit.mjs` (Edge headless piloté en CDP, un onglet isolé par page) qui vérifie 19 vues (chat, mode Code + panneau Contexte, 8 onglets Réglages, thèmes sombre/clair, palettes minuit/sable) : présence des contenus, 0 curseur, débordement horizontal, contrastes WCAG calculés sur le DOM rendu, erreurs console, captures PNG dans `screenshots/` (ignoré). Résultat final : 19/19 pages OK, 1 487 textes échantillonnés, 0 échec de contraste, 0 débordement, 0 erreur console. Correctifs appliqués : jeton `--accent-text` (calcul WCAG `accessibleAccentText` ≥ 5:1 sur la surface secondaire, publié par `applyAppearance`, fallback CSS) et bascule de tous les `text-accent` → `text-accent-text` ; `--c-faint` éclairci/assombri sur les 12 palettes (dont sable/porcelaine sombre) ; jetons sémantiques `--c-ok`/`--c-warn`/`--c-danger` ajustés (clair : #10603a/#7a4e00/#a81f1b ; sombre danger #f46a6a) ; couleurs de code `--hl-comment`/`--hl-string`/`--hl-keyword`/`--hl-type` en clair ; palettes personnalisées dérivées : muted/faint recalculés pour tenir AA ; infobulles `data-tip` en `display:none` hors survol (elles créaient un débordement horizontal de 4 à 37 px). Test Vitest de contraste systématique ajouté : parse `globals.css` et vérifie fg/muted/faint/ok/warn/danger (+ fonds teintés 10 % et code) sur les 12 palettes × 2 thèmes. Vérifs : typecheck, lint, 106 tests Vitest (26 fichiers), build Vite OK.
- [2026-12-18 17:30] **Parcours utilisateur réels + clés i18n** : nouveau script `app/scripts/ui-flows.mjs` (Edge headless/CDP, backend simulé) qui déroule 7 parcours de bout en bout : envoi chat + streaming + fin ; hub HF (recherche → dépôt → fichier → téléchargement → Pause → Reprendre → import → Charger) ; MCP (catalogue → dossier → Installer → test « Connexion réussie » → exemple prérempli → Enregistrer) ; intégrations (fournisseur personnalisé → test endpoint → filtre catégorie → recherche) ; apparence (stepper −/+ 14→15 px avec `--font-size` à jour, préréglage 16 px, animations coupées, palette Minuit, thème clair, `--accent-text` calculé) ; voix (débit 1.0→1.1→1.5, voix listées, test sans erreur) ; mode Code (branche Git, fichier inclus + fichier introuvable signalé, niveau Strict, envoi + réponse). 7/7 OK. Deux clés i18n réellement manquantes trouvées et ajoutées (`hubs.search`, `message.download`) ; nouveau test `src/i18n/i18n.test.ts` : parité fr/en des clés + toutes les clés `t("…")` du code existent (pluriels compris). Audit visuel rejoué : 19/19 pages OK. Vérifs : typecheck, lint, 108 tests Vitest (27 fichiers), build Vite OK.
- [2026-12-18 19:30] **Pack v2 appliqué (skills/) : audit, chemins, permissions, diagnostics, architecture** — Règles du pack ajoutées à `CLAUDE.md` (séparation Chat/Code, slugs, chemins, UI, dictée, modes de permission), `CHANGELOG.md`, `docs/audit/functional-matrix.md` (21 vues / 8 parcours, écarts restants), `docs/reference/claude-desktop/README.md`, captures copiées dans `docs/audit/after/`. **Chemins Windows** : module `app/src-tauri/src/paths.rs` (`canonical`, `clean_str`, `strip_verbatim`, 2 tests) — tous les `std::fs::canonicalize` remplacés (code, context, local, commands), `LocalEngine::load` normalise les chemins enregistrés, `cleanWindowsPath` côté frontend (`workspaceOf`). **Modes de permission Claude Desktop** : `ApprovalLevel` = manuel / accepter les modifs / plan / auto / bypass (`policy_for`, `is_dangerous_command` : rm -rf, git push --force, del /s, Remove-Item -Recurse, curl|sh, format…, 3 tests) ; Plan refuse écriture et commandes avec consigne de plan ; Auto demande pour les commandes sensibles ; Bypass confirmé dans l'UI et signalé en rouge ; alias des anciennes valeurs (`strict`/`standard`/`trusted`) conservés. **Diagnostics** : `store::clear_requests`, journalisation des requêtes Chat direct et Code direct (source/modèle résolus, latence, jetons, statut, erreur redactée par le stockage), commandes `list_requests`/`clear_requests`, onglet Réglages → Diagnostics (`DiagnosticsTab.tsx` : journal, test de fournisseur avec hôte/clé/erreur réelle, copie curl à clé masquée, effacement), 5 tests Vitest + test store. **Séparation Chat/Code** : `pickModel`/`isLocal` déplacés dans `lib/modelPick.ts`, `CodeTranscript` ne réutilise plus `MessageItem` (bulle utilisateur propre au Code), `CustomPalettes` sans hex en dur (ACCENTS + `COLOR_INPUT_FALLBACK`), test `lib/architecture.test.ts` (aucun import croisé, aucune couleur hex dans les composants, jetons de mouvement + reduced-motion, aucun `input[type=range]`). Vérifs : `cargo fmt --check`, clippy workspace `-D warnings`, `cargo test --workspace` (149 tests, 0 échec), typecheck, lint, 121 tests Vitest / 30 fichiers, build Vite OK, audit navigateur 21/21 vues (1 723 textes, 0 échec AA), parcours 8/8 OK. Non vérifié : app Tauri réelle (dialogs natifs, FontFace, SAPI, téléchargements réels) ; refonte profonde du mode Code (volets terminal/diff, sessions parallèles, ACP) encore à faire.

- [2026-12-18 21:10] **Mode Code — agent enrichi, diff, tâches, points de contrôle (lot G)** — Backend : nouveaux outils `glob`, `grep`, `edit_file` (unicité, `replace_all`), `todo_write`, `web_search`, `web_fetch` en plus des existants ; `textdiff.rs` (diff unifié compact, +N −M), `checkpoints.rs` (instantané des fichiers avant chaque tour d'édition, restauration sans Git), migration `store/migrations/0002_code_events.sql` + `log_code_event`/`list_code_events`/`clear_code_events`, événements typés `code:event` (`tool_start/progress/end`, `edit`, `todos`, `checkpoint`, `queue`, `finished`), file d'orientation (correction pendant un tour, insérée au tour suivant sans arrêt), `code_approve` avec motif de refus transmis au modèle, commandes `code_events`/`code_checkpoints`/`code_restore`. Tests de boucle d'agent (faux modèle scripté, 26 tests dans `code_loop_tests.rs` : message simple, approbations once/always/deny motivé, Plan, Stop qui tue une commande, correction en file, deux sessions parallèles, point de contrôle restauré, reprise après réouverture du store, glob/grep/todos, parsing DDG). Frontend : `CodePanel.tsx` (panneau à onglets Contexte / Diff / Tâches / Points, vue diff colorée + troncature, progression des tâches, restauration en deux temps), `CodeContextPanel` intégrable (`embedded`), badge `+N −M` dans l'en-tête du mode Code, fusion événements persistés + directs, `CodeTranscript` nomme les nouveaux outils et liste les sources web, mock de démonstration (tâches + point de contrôle + édition émis pendant le flux), i18n fr/en. Docs : captures Claude Desktop copiées dans `docs/reference/claude-desktop/` (7 PNG + démo mp4), matrice fonctionnelle mise à jour, CHANGELOG. Vérifs : `cargo fmt --check`, clippy `-D warnings`, `cargo test --workspace` (176 tests dont 85 desktop, 3 ignorés, 0 échec), typecheck, lint, 129 tests Vitest / 31 fichiers, build Vite OK, audit navigateur 25/25 vues (1 858 textes, 0 échec AA, 0 débordement, 0 erreur console), parcours 8/8 OK (dont diff +3 −1, tâches 1/2, point de contrôle restaurable). Note : un hunk `@@` en `text-tone-2` échouait AA en clair, corrigé en `text-accent-text`. Prochaines étapes : sessions parallèles visibles dans l'UI, volets déplaçables (terminal xterm.js / éditeur / aperçu), commentaires de diff, agents ACP (Rovo Dev) en mode Code, vérification dans l'app Tauri réelle.

- [2026-12-18 23:30] **Fournisseurs d'agents ACP / CLI (lot H)** — Backend : `acp.rs` (client Agent Client Protocol stdio JSON-RPC 2.0 : `initialize` v1 avec repli v2, `session/new`, `session/prompt`, notifications `session/update`, requêtes `session/request_permission` relayées vers l'UI, `session/cancel` + arrêt du processus après 3 s, vidage des mises à jour en attente avant la réponse finale, stderr des 40 dernières lignes dans les erreurs) ; `agents.rs` (définitions validées `agents.json` avec `deny_unknown_fields`, import/export JSON, enveloppe CLI texte/NDJSON avec jetons `{prompt}`/`{cwd}`/`{model}`, prompt par stdin sinon, délai maximal, code de sortie + stderr dans l'erreur, secrets `secret:<nom>` via le trousseau, test réel commande + `auth.check` + handshake ACP, une session ACP par conversation réutilisée, fermeture à l'arrêt de l'app) ; mapping ACP → transcript (texte, réflexion, outils + résultats, diffs `+N −M` journalisés, plan → tâches), permissions selon le mode (Manuel/Demander, AcceptEdits, Plan refuse éditions/commandes, Auto sauf commandes dangereuses, Bypass explicite), commandes `agents_list/save/delete/test/import/export`, `agent_set_secret`, `code_send` avec `agentId` (tag `agent:<id>`). Frontend : `AgentProviders.tsx` dans Intégrations (liste, test avec détails/sortie brute, secret par agent, assistant d'ajout avec modèles Rovo Dev / ACP / CLI, import JSON), `AgentPicker.tsx` dans le mode Code (moteur = agent ou modèle, pastille active, modèle remplacé), `lib/agentCatalog.ts`, contrat/api/mock/i18n fr/en, stub `ResizeObserver` dans le setup Vitest. Vérifs : `cargo fmt --check`, clippy workspace `-D warnings`, `cargo test --workspace` (184 tests dont 93 desktop : 8 nouveaux tests agents — validation, import/export, secrets, CLI texte/NDJSON/erreur/timeout, faux agent ACP Node avec permission/plan/diff/annulation/test), typecheck, lint, 134 tests Vitest / 33 fichiers, build Vite OK, `cargo build --workspace` OK (binaires `target/debug/confluo-desktop.exe` et `confluo.exe`), audit navigateur 27/27 vues (2 285 textes, 0 échec AA), parcours 9/9 OK (dont agents ACP/CLI + moteur agent en mode Code). Non vérifié : vrai `acli rovodev acp` (non installé sur la machine). Prochaine étape : sessions parallèles visibles + volets redimensionnables/déplaçables, puis commentaires de diff.

- [2026-12-19 00:30] **Mode Code — sessions parallèles, volets Fichiers / Terminal, panneau redimensionnable (lot I)** — Backend : `code::DirEntryInfo` + `dir_entries` (tri dossiers puis fichiers, chemins confinés, test `dir_entries_lists_folders_first_and_confines_paths`) ; `read_file` refuse les binaires avec un message clair ; commandes `code_list_dir` et `code_read_file` (numéroté, 800 lignes, 200 Ko). Frontend : état `codeRunning` dans le store (indicateur `role="status"` à point pulsé dans la barre latérale, posé à l'envoi, effacé sur `code:event` `finished`, mock émet `finished` en fin de flux Code) ; `CodeFilesPanel.tsx` (parcours, parent/actualiser, aperçu lecture seule) et `CodeTerminalPanel.tsx` (historique `run_command` commande/sortie/statut) dans `CodePanel` (onglets en icônes `aria-label` + infobulles : Contexte, Fichiers, Diff, Terminal, Tâches, Points) ; poignée `role="separator"` dans `CodeView` (souris + clavier ←/→, 240–640 px, mémorisée `confluo.code.panelWidth`). Corrigé : suppression de l'invalidation `allConversations` avant `code_send` dans `CodeView.send` (une nouvelle session Code pouvait rester absente de la barre latérale) ; test Vitest nettoie aussi `chatConversationId`/`codeConversationId`/`codeRunning`. Vérifs : `cargo fmt --check`, clippy workspace `-D warnings`, `cargo test --workspace` (185 tests dont 94 desktop, 3 ignorés), typecheck, lint, 142 tests Vitest / 35 fichiers, `vite build`, `cargo build --workspace` OK, audit navigateur 29/29 vues (2 622 textes, 0 échec AA, 0 débordement, 0 erreur console), parcours 9/9 OK (dont redimensionnement clavier, Fichiers/README, Terminal vide). Prochaine étape : commentaires de diff en ligne, puis terminal interactif / éditeur.

- [2026-12-19 01:15] **Commentaires de diff en ligne (lot J)** — `CodePanel.tsx` : parsing des hunks unifiés (`parseDiff`, numéro de ligne nouveau pour `+`, ancien pour `−`, hunks et en-têtes non commentables), bouton par ligne `aria-label` « Commenter la ligne N : texte » (visible au survol/focus), éditeur inline (textarea, Échap annule, Ctrl/⌘+Entrée envoie), commentaire envoyé conservé sous la ligne, rappel `code.panel.diffHint` ; `onComment` transmis par `CodeView` (`commentDiff`) qui compose le message `code.comment.prompt` et passe par `send` (donc file d'orientation automatique si un tour tourne). i18n fr/en (`code.comment.*`). Tests : CodePanel (envoi du commentaire avec chemin/ligne/texte/corps), CodeView (le commentaire part dans `codeSend`), parcours `code-contexte-fichiers-et-envoi` étendu (commentaire sur `+const demo = true;` → message visible). Vérifs : typecheck, lint, `npx vitest run` 144 tests / 35 fichiers, `vite build`, `cargo build --workspace` OK, audit navigateur 29/29 vues (2 605 textes, 0 échec AA, 0 débordement, 0 erreur console), parcours 9/9 OK (relancé après un aléa de timing sur le hub HF). Prochaine étape : terminal interactif / éditeur éditable, puis vérification dans l'app Tauri réelle.

- [2026-12-19 02:00] **Éditeur de fichier dans le volet Fichiers (lot K)** — Backend : `code::read_text_file` / `save_text_file` (confinement au dossier, 512 Ko max, binaires refusés, fichiers existants), commandes `code_read_raw` / `code_write_file`, test `read_and_save_text_file_roundtrip_and_confinement`. Frontend : `CodeFilesPanel.tsx` passe en édition (bouton Modifier, textarea monospace, Échap annule, Ctrl/⌘+S enregistre), Enregistrer avec spinner, « Fichier enregistré », rechargement de l'aperçu, erreurs affichées ; mock avec `state.files` (README.md, src/main.rs, src/lib.ts) et `code_read_raw`/`code_write_file` ; i18n fr/en. Test Vitest d'édition/enregistrement + parcours `code-contexte-fichiers-et-envoi` étendu (Modifier → contenu → Enregistrer → aperçu). Vérifs : `cargo fmt --check`, clippy `-D warnings`, `cargo test --workspace` (186 tests dont 95 desktop, 3 ignorés), typecheck, lint, 145 tests Vitest / 35 fichiers, `vite build`, `cargo build --workspace` OK, audit navigateur 29/29 vues (2 771 textes, 0 échec AA, 0 débordement, 0 erreur console), parcours 9/9 OK (relancé après un aléa de timing sur le hub HF). Prochaine étape : terminal interactif xterm.js, puis vérification dans l'app Tauri réelle.

- [2026-12-19 03:00] **Pack v3 + terminal interactif xterm.js (lot L)** — Pack v3 appliqué : skills v3 copiés dans `.claude/skills/` (5 nouveaux, 6 mis à jour), commandes `/confluo-install-skills` et `/confluo-design-pass`, agent `design-reviewer`, captures `docs/reference/ref-0..3` + README, `UPDATE_PROMPT_V3.md` et `CLAUDE.append-v3.md` à la racine, section « Ajouts v3 » ajoutée à `CLAUDE.md`. Terminal interactif : `app/src-tauri/src/terminal.rs` (shell `cmd.exe /Q /D` ou `$SHELL` dans le dossier de travail, pipes stdin/stdout/stderr, `CREATE_NO_WINDOW`, superviseur kill/EOF, `TerminalManager` dans `AppState` + `close_all` à l'arrêt, test `shell_echoes_written_command`), commandes `terminal_open/write/resize/close`, événements `terminal:data/exit` ; frontend `CodeLiveTerminal.tsx` avec `@xterm/xterm@6.0.0` + `@xterm/addon-fit@0.11.0` (thème par jetons CSS, FitAddon + ResizeObserver, saisie/redimensionnement/fermeture), intégré à l'onglet Terminal au-dessus de l'historique `run_command` ; mock shell simulé (écho, `pwd`, `ls`, `help`, `echo`, `clear`) ; i18n fr/en. Vérifs : `cargo fmt --check`, clippy workspace `-D warnings`, `cargo test --workspace` (187 tests dont 96 desktop, 3 ignorés), typecheck, lint, 147 tests Vitest / 36 fichiers, `vite build`, `cargo build --workspace` OK, audit navigateur 29/29 vues (2 723 textes, 0 échec AA, 0 débordement, 0 erreur console), parcours 9/9 OK (dont xterm monté + accueil simulé). Non vérifié : shell réel dans l'app Tauri (test Rust du shell OK hors Tauri), PTY complet (vim/top). Prochaine étape : appliquer `UPDATE_PROMPT_V3.md` (étape 1 : capacités des modèles non agentiques, puis mise en page colonne centrée + panneau en carte).
