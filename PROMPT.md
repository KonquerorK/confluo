# Mission

Crée **"Hub"** (nom provisoire, propose-moi 3 alternatives) : un client desktop d'IA **multi-provider et multi-source**, très proche de l'expérience de **Claude Desktop**, avec en plus la philosophie d'**Ollama** : une app légère dans la barre système, une CLI, et un **serveur local compatible OpenAI** qui unifie tous les modèles derrière une seule URL.

Les modèles peuvent venir de trois familles, toutes utilisables de la même façon dans l'UI et via l'API locale :
1. **Cloud** (OpenAI, Anthropic, Gemini, OpenRouter, tout provider compatible OpenAI)
2. **Serveurs locaux existants** (Ollama, LM Studio, llama.cpp server, vLLM…)
3. **Moteur local intégré** (llama.cpp) pour exécuter directement des fichiers **GGUF**, notamment téléchargés depuis **Hugging Face**

Cible principale : **Windows 10/11**. macOS et Linux doivent rester possibles sans réécriture.

# Méthode de travail (obligatoire)

1. Lis `CLAUDE.md` et les skills `hub-*` du projet. Utilise `brainstorming` puis `writing-plans`. **Ne code rien avant que j'aie validé le plan.**
2. **Pose-moi tes questions d'abord**, en une seule fois, 8 maximum, uniquement si le contexte manque vraiment. Pour chaque question, propose une réponse par défaut pour que je puisse répondre "ok par défaut".
3. Utilise **Context7** pour vérifier la doc actuelle de chaque SDK, API ou outil avant de l'utiliser (Tauri 2, `rmcp`, API Hugging Face Hub, options de `llama-server`, formats des providers). N'invente aucune signature d'API ni aucun flag.
4. Travaille par phases, chacune dans son worktree git (`using-git-worktrees`), commits atomiques (Conventional Commits).
5. Parallélise avec des sous-agents (`dispatching-parallel-agents`) : un pour le backend Rust (providers, gateway, engine, models, mcp), un pour le frontend.
6. TDD (`test-driven-development`) sur les adapters, le routeur, le téléchargeur et le parseur GGUF.
7. Avant de dire qu'une phase est terminée : build, tests, clippy, lint, typecheck, **et vérification visuelle de l'app lancée avec `tauri-mcp-cli`** (`verification-before-completion`). Pas de "ça devrait marcher".
8. Revue de code entre les phases (`requesting-code-review`). Débogage méthodique (`systematic-debugging`) pour le streaming SSE, l'IPC et le sidecar.
9. Quand tu modifies du code existant, ne me renvoie que les fonctions ou fichiers modifiés, et ne casse rien de ce qui marche déjà.
10. Choisis toujours la solution la plus robuste et la plus rapide à livrer. Préfère les crates et libs éprouvées à du code maison. **N'écris jamais de moteur d'inférence** : utilise llama.cpp.

# Outils installés

- **Skills** : brainstorming, writing-plans, executing-plans, using-git-worktrees, dispatching-parallel-agents, subagent-driven-development, test-driven-development, systematic-debugging, verification-before-completion, requesting-code-review, frontend-design, tauri-v2, rust-engineer (ou équivalent)
- **Skills du projet** (dossier `.claude/skills/`) : `hub-provider-adapter`, `hub-openai-gateway`, `hub-local-engine`, `hub-model-manager`, `hub-mcp-client`, `hub-chat-ui`, `hub-security`, `hub-release`
- **MCP** : Context7, tauri-mcp-cli
- Pour toute crate peu connue, génère d'abord un skill depuis docs.rs (`rust-skill-creator`) si disponible, sinon passe par Context7.

# Stack imposée (sauf objection argumentée)

- **Tauri 2** (backend Rust, binaire léger, installeur MSI/NSIS, updater signé)
- **Frontend** : React + TypeScript + Vite + Tailwind + shadcn/ui, Zustand, TanStack Query, react-markdown + remark-gfm + KaTeX, Shiki ou highlight.js, Mermaid pour les diagrammes
- **Backend Rust** : tokio, axum, reqwest + eventsource-stream, serde, thiserror, tracing, `rmcp` (SDK MCP officiel, à vérifier via Context7)
- **Stockage** : SQLite via `sqlx` (conversations, messages en arbre, projets, usage, modèles), migrations versionnées
- **Secrets** : crate `keyring`. **Jamais de clé API ou de token HF en clair** sur disque, dans les logs ou dans le frontend.
- **CLI** : binaire `hub` (clap), même cœur Rust
- **Plugins Tauri** : tray, global-shortcut, autostart, single-instance, updater, dialog, fs (avec capabilities minimales)

# Architecture : workspace Cargo

- `core/` : traits, types unifiés (messages, chunks, usage, erreurs), routeur, registre de modèles
- `providers/` : un module par provider cloud et par serveur local externe, derrière le trait `Provider`
- `engine/` : sidecar llama.cpp (téléchargement du binaire adapté au matériel, lancement, health check, déchargement, multi-modèles)
- `models/` : registre local, client Hugging Face Hub, import Ollama, parseur GGUF, téléchargeur avec reprise
- `hardware/` : détection CPU/RAM/GPU/VRAM
- `mcp/` : client MCP (stdio + HTTP streamable), permissions, boucle d'outils
- `server/` : serveur axum local (API OpenAI, API Ollama optionnelle)
- `cli/` : commande `hub`
- `app/` : Tauri + frontend

Trait `Provider` (à affiner) : `list_models`, `chat`, `chat_stream` (flux de `ChatChunk`), `embeddings`, `capabilities` (vision, tools, json mode, reasoning, contexte max), `validate`.
Format interne unique de messages (rôles, contenu texte et images, tool calls, blocs de raisonnement, usage). Chaque adapter traduit depuis et vers ce format. Le moteur local est exposé comme un provider comme les autres.

# Sources de modèles

## A. Cloud
- Phase 1 : OpenAI, Anthropic, provider générique "OpenAI-compatible" (base URL + clé, **configurable dans l'UI sans recompiler** : DeepSeek, Groq, Mistral, xAI, Together, Fireworks, Perplexity…)
- Phase 2 : Gemini, OpenRouter
- Phase 4 : Azure OpenAI, AWS Bedrock, Vertex AI

## B. Serveurs locaux externes (détection automatique)
Ollama (`:11434`), LM Studio (`:1234`), llama.cpp server, vLLM, KoboldCpp, text-generation-webui. Scan des ports connus au démarrage, ajout en un clic, liste des modèles récupérée dynamiquement.

## C. Moteur local intégré
- Sidecar **`llama-server`** (llama.cpp). Il expose déjà une API compatible OpenAI : l'adapter ressemble à l'adapter générique, seul le cycle de vie est nouveau.
- Téléchargement automatique du bon binaire selon le matériel (CUDA, Vulkan, Metal, CPU AVX2) depuis les releases officielles, avec vérification de hash
- Lancement à la demande, déchargement après inactivité, un ou plusieurs modèles selon la RAM/VRAM, arrêt propre à la fermeture, port aléatoire local, token interne

# Gestionnaire de modèles locaux

## Hugging Face (GGUF)
- Recherche dans l'app via l'API Hub (filtre `gguf`, tri téléchargements/likes), fiche du modèle (README, tailles, quantizations)
- Liste des fichiers GGUF d'un repo avec taille et quantization, **recommandation automatique** de la quantization qui tient dans la RAM/VRAM détectée
- Téléchargement robuste : reprise (HTTP Range), progression, vitesse, pause/annulation, file d'attente, SHA256, GGUF multi-parts
- Modèles gated/privés avec token HF (via `keyring`)
- Import d'un `.gguf` local (glisser-déposer, "ouvrir avec")
- Collage d'une URL ou d'un identifiant `hf.co/owner/repo:quant` pour télécharger

## Ollama
- Détecter une installation existante et **réutiliser ses modèles sans les dupliquer** (manifests + blobs dans le dossier de modèles Ollama, respecter `OLLAMA_MODELS`)
- Pull depuis le registre Ollama avec progression
- Exposer une **API compatible Ollama** optionnelle (`/api/chat`, `/api/generate`, `/api/tags`), désactivée si le port est déjà pris

## Stockage et métadonnées
- Dossier de modèles configurable, espace disque affiché, suppression propre
- Lecture des métadonnées GGUF (architecture, contexte max, quantization, template de chat, présence de `mmproj`) pour pré-remplir les réglages

## Paramètres d'exécution par modèle
- Contexte, couches GPU, threads, batch, flash attention, KV cache quantifié, mmap
- Sampling : temperature, top_p, top_k, min_p, repeat_penalty, seed, stop
- Template de chat : auto depuis le GGUF, surchargeable
- Profils sauvegardables

## Matériel
Détection CPU/RAM/GPU/VRAM, mémoire utilisée par les modèles chargés, avertissement avant téléchargement si le modèle ne tiendra pas, embeddings locaux, vision (GGUF + `mmproj`).

# Serveur local (cœur du produit)

- Écoute sur `127.0.0.1:<port>` uniquement (défaut proposé : 11500, configurable)
- Endpoints OpenAI : `POST /v1/chat/completions` (SSE inclus, tools, vision), `GET /v1/models`, `POST /v1/embeddings`
- Nommage : `source/modèle` (ex. `anthropic/claude-sonnet`, `ollama/llama3.1`, `local/qwen2.5-7b-q4_k_m`, `hf/owner/repo:Q4_K_M`)
- Token d'authentification local optionnel
- Routage : **fallback** automatique entre providers, retries avec backoff, timeouts, **alias de modèles** (`fast`, `smart`, `local`)
- Journal des requêtes, usage (tokens, coût estimé), annulation propre à la déconnexion du client

# Expérience type Claude Desktop

**Chat**
- Sidebar : conversations récentes, recherche plein texte, épinglage, tags, export Markdown/JSON
- Streaming fluide, Markdown, LaTeX, tableaux, coloration du code, copier
- Éditer un message et brancher une nouvelle réponse (**arbre de versions** `< 2/3 >`), régénérer, stop
- Bloc de **raisonnement** repliable pour les modèles qui l'exposent
- Pièces jointes : images, PDF, fichiers texte/code (extraction côté Rust), glisser-déposer, coller une capture
- Sélecteur de modèle dans la zone de saisie, regroupé par source (Cloud / Local), avec badges (vision, tools, reasoning)
- **Changement de modèle ou de provider en cours de conversation**, comparaison côte à côte de 2 ou 3 modèles

**Projects** : espaces avec instructions personnalisées et base de connaissance de fichiers, héritées par leurs conversations.

**Artifacts** : panneau latéral pour code, HTML, SVG, Mermaid, documents ; aperçu **sandboxé** (iframe `sandbox`, CSP stricte, aucun accès réseau ni système), versions, copier/télécharger.

**MCP (très important)**
- Client MCP complet (stdio + HTTP streamable), gestion des serveurs dans l'UI, **import du format `claude_desktop_config.json` tel quel** (clé `mcpServers`)
- Découverte tools/resources/prompts, **confirmation avant chaque appel d'outil** (une fois / toujours pour ce serveur / refuser)
- Boucle d'agent : tool call, résultat, reprise, jusqu'à la réponse finale ; fonctionne avec tout modèle supportant le function calling, y compris local
- Badge d'avertissement pour les modèles locaux qui gèrent mal les tools
- Logs des appels MCP consultables

**Outils intégrés** : recherche web (provider configurable), lecture de fichiers locaux autorisés, exécution de code en sandbox (phase 4)

**Personnalisation** : instructions globales, styles de réponse, mémoire optionnelle, consultable et effaçable.

**Système** : fenêtre rapide par raccourci global (Quick Entry), icône système, lancement au démarrage (optionnel), notifications, thème clair/sombre, palette de commandes (Ctrl+K), raccourcis clavier, FR par défaut + EN, updater signé, crash reports en opt-in.

**Mode confidentialité** : un interrupteur qui verrouille l'app sur les modèles 100 % locaux, sans aucun appel sortant sauf les téléchargements de modèles.

Utilise `frontend-design` et le skill `hub-chat-ui` : une identité visuelle propre, sobre et dense en information, pas un template générique.

# Qualité et sécurité

- Erreurs typées, messages provider lisibles dans l'UI (quota, clé invalide, modèle indisponible, VRAM insuffisante)
- Redaction des clés et tokens dans tous les logs
- Annulation propre des requêtes en cours (bouton Stop), y compris côté sidecar
- Capabilities Tauri minimales, aucune commande exposée au frontend sans validation d'entrée
- Tests : adapters (mocks HTTP `wiremock`), serveur (intégration), téléchargeur (reprise), parseur GGUF (fichiers fixtures), e2e minimal de l'UI via `tauri-mcp-cli`
- CI GitHub Actions : build Windows, clippy, rustfmt, tests, eslint, typecheck, audit des dépendances (`cargo audit`/`cargo deny`)
- README complet, `CLAUDE.md` à la racine, `CHANGELOG.md`

# Phases

- **Phase 1 (MVP bout en bout)** : workspace, trait `Provider`, adapters OpenAI + Anthropic + Ollama + OpenAI-compatible, serveur `/v1/chat/completions` en streaming, UI de chat avec sidebar et sélecteur de modèle, stockage SQLite
- **Phase 2** : moteur local llama.cpp embarqué, gestionnaire de modèles Hugging Face GGUF, import Ollama, détection matériel, Gemini et OpenRouter, détection des serveurs locaux externes
- **Phase 3** : client MCP + boucle d'agent, Projects, Artifacts, pièces jointes (images/PDF), arbre de versions, comparaison côte à côte, vision locale
- **Phase 4** : RAG local, dictée vocale (whisper.cpp), exécution de code en sandbox, API compatible Ollama, Azure/Bedrock/Vertex, updater et packaging signé, mode confidentialité complet

# Livrables de la première session

1. Questions de cadrage (8 max, avec réponse par défaut)
2. Plan détaillé des 4 phases avec complexité et risques
3. **Après validation uniquement** : la Phase 1 complète

Commence par le brainstorming et le plan. N'écris pas de code avant ma validation.
