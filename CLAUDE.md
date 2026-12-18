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

## Ajouts v2 (pack skills/ — règles à respecter)

### Nom et périmètre
L'app s'appelle **Confluo** (nom de code historique : Hub). Deux modes séparés : **Chat** et **Code**.

### Règles ajoutées
- **Chat et Code sont strictement séparés** (features, stores, tables). Règle de lint : aucun import croisé (test `src/lib/architecture.test.ts`).
- Identifiants techniques de modèle/provider = **slugs stables** ; jamais un libellé d'affichage (espaces, emoji, `:`) comme identifiant.
- Une seule fonction de résolution des identifiants (clés `keyring`, URL, en-têtes) utilisée par tous les chemins.
- Aucun message d'erreur qui fusionne plusieurs causes ; afficher statut + provider + modèle + hôte ; jamais de secret.
- Chemins : normaliser (pas de préfixe `\?\`) avant affichage et avant de les passer aux outils (`app/src-tauri/src/paths.rs`).
- UI : tokens uniquement (pas de couleur en dur), chaînes via i18n (fr par défaut, test de parité fr/en et de clés manquantes `src/i18n/i18n.test.ts`), animations via les motion tokens, `prefers-reduced-motion` respecté, contrastes AA vérifiés (`src/lib/appearance.test.ts`).
- Dictée : capture audio native Rust ; ne pas dépendre de la reconnaissance vocale du navigateur.
- "Retirer un modèle de Confluo" ne supprime jamais un fichier externe.

### Modes de permission du mode Code
`Manuel` (lecture libre, modifications/commandes/MCP demandent un accord) · `Accepter les modifs` (écriture libre, commandes/MCP demandent un accord) · `Plan` (aucune écriture/commande) · `Auto` (écriture et commandes libres sauf commandes dangereuses) · `Bypass` (tout autorisé, avertissement + confirmation).

### Outils et références
Skills du pack dans `skills/` (`hub-*`, `CLAUDE.append.md`, `UPDATE_PROMPT.md`), commandes `/confluo-audit`, `/confluo-fix-bugs`, `/confluo-redesign`, `/confluo-verify`, agents `bug-triager`, `design-reviewer`.
Audit fonctionnel : `docs/audit/functional-matrix.md`, captures `docs/audit/after/`, références `docs/reference/claude-desktop/` (à fournir).
Scripts de vérification navigateur : `npm --prefix app run audit` / `flows` (Edge headless via CDP, backend simulé).

## Ajouts v3 (à coller à la fin de CLAUDE.md)

### Mise en page
- Une **colonne centrale unique** (`max-w-[44rem]`) pour messages + composer, **centrée dans l'espace libre** ; panneaux latéraux = **cartes flottantes** séparées ; test d'alignement automatisé.

### Modèles
- Toute requête avec outils passe par `capabilities(model)` ; un modèle **non agentique** déclenche bannière + repli en mode conversation, jamais d'échec silencieux.

### UI
- Stack : **shadcn/ui** (docs via `npx shadcn@latest docs`), blocs **Cilo** (Base UI requis ; CLI plutôt que MCP à cause du quota de 50 appels/jour), primitives **assistant-ui** (après spike), audit **web-design-guidelines** après chaque étape.
- Icônes : **Phosphor uniquement** (regular au repos, fill actif). Pas d'emoji-icône.
- Toute transition utilise les motion tokens ; UI optimiste ; squelettes ; 60 fps ; `prefers-reduced-motion`.
- Références visuelles : `docs/reference/` (lire le README du dossier).
