# Confluo : client desktop IA multi-provider

Client desktop (Tauri 2) type Claude Desktop + Ollama : chat multi-modèles, serveur local compatible OpenAI, moteur local llama.cpp (GGUF, Hugging Face), import Ollama, client MCP.

## Règles de travail
- Ne jamais coder avant validation du plan. Poser les questions de cadrage d'abord (8 max, avec réponse par défaut).
- Vérifier toute API/flag dans la doc actuelle (Context7, docs.rs, dépôt officiel) avant usage. Ne rien inventer.
- Fichiers complets à chaque modification. Ne rien casser de ce qui marche.
- Une phase n'est terminée qu'après : `cargo build`, `cargo test`, `cargo clippy -- -D warnings`, `cargo fmt --check`, lint + typecheck frontend, et vérification visuelle de l'app lancée.
- Commits Conventional Commits, un worktree par phase.
- Ne jamais écrire de moteur d'inférence : sidecar llama.cpp uniquement.

## Architecture (workspace Cargo)
| Crate | Rôle |
|---|---|
| `core` (`confluo-core`) | types unifiés, trait `Provider`, erreurs, routeur (alias, retries, fallback), `Secret`, redaction |
| `providers` (`confluo-providers`) | adapters cloud + serveurs locaux externes ; contrat `ProviderConfig` / `build_provider` |
| `store` (`confluo-store`) | SQLite (sqlx, migrations), conversations en arbre, FTS, réglages ; secrets via `keyring` |
| `server` (`confluo-server`) | axum : API OpenAI (+ API Ollama optionnelle en phase 4) |
| `cli` (`confluo-cli`, binaire `confluo`) | CLI |
| `app/src-tauri` | Tauri 2 ; `app/` = frontend React/TS |
| `engine`, `models`, `hardware`, `mcp` | phases 2 et 3 |

## Conventions
- Rust : `thiserror` dans les libs, `anyhow` seulement dans `cli`/`app`. Pas d'`unwrap()` hors tests. `tracing` partout, jamais de `println!` (sauf sortie CLI explicite).
- Async : tokio ; tout appel bloquant ou CPU-lourd dans `spawn_blocking`.
- Nommage des modèles : `source/modèle` (`openai/gpt-4o`, `ollama/llama3.1`, `local/<fichier>`, `hf/owner/repo:Q4_K_M`).
- Secrets : `keyring` uniquement (service `confluo`, compte `provider:<id>`). Redaction des clés dans les logs (`confluo_core::redact`).
- Frontend : React + TS strict, Zustand (état UI), TanStack Query (données). Textes via i18n (fr par défaut, en).
- Tauri : capabilities minimales, chaque commande valide ses entrées.

## Commandes
- `npm --prefix app run tauri dev` : lancer l'app
- `cargo test --workspace` / `cargo clippy --workspace --all-targets -- -D warnings` / `cargo fmt --all --check`
- `npm --prefix app run lint` / `npm --prefix app run typecheck` / `npm --prefix app test`
- `cargo run -p confluo-cli -- serve` : serveur local seul

## Skills du projet
`hub-provider-adapter`, `hub-openai-gateway`, `hub-local-engine`, `hub-model-manager`, `hub-mcp-client`, `hub-chat-ui`, `hub-security`, `hub-release` (dans `.claude/skills/`). Les lire avant de toucher au domaine correspondant.

## Décisions figées
- Port serveur par défaut : 11500, `127.0.0.1` uniquement.
- Le moteur local passe par `llama-server` ; l'adapter est quasi identique à l'adapter OpenAI-compatible.
- Les artifacts s'exécutent toujours dans une iframe sandboxée sans réseau.
- Tauri **2.x** (crates.io propose 3.0-alpha : ne pas l'utiliser).
- Gestionnaire de paquets JS : npm (pnpm/corepack absents de la machine de dev).
