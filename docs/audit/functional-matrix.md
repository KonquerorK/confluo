# Matrice fonctionnelle — Confluo v2

Audit réalisé sans modifier le comportement attendu, sur le **backend simulé** (mode `?demo`, identique au contrat IPC) avec Edge headless piloté en CDP :

- `app/scripts/ui-audit.mjs` — 29 vues (chat, mode Code + panneau Contexte, panneau à onglets Fichiers / Diff / Terminal / Tâches / Points de contrôle en sombre et clair, section Agents (ACP / CLI) en sombre et clair, 9 onglets Réglages dont Diagnostics, thèmes sombre/clair, palettes minuit/sable) : contenus attendus, absence de curseur, débordement horizontal, **contrastes WCAG calculés sur le DOM rendu** (2 723 textes échantillonnés), erreurs console, captures dans `docs/audit/after/`.
- `app/scripts/ui-flows.mjs` — 9 parcours réels de bout en bout (clics, saisies, streaming, progression, test de fournisseur, agents ACP/CLI).
- Tests : Rust workspace (187 tests dont 96 desktop, 3 ignorés), Vitest (147 tests / 36 fichiers), `cargo fmt --check`, `cargo clippy -D warnings`, `tsc --noEmit`, `eslint`, `vite build`, `cargo build --workspace`.

Résultat de la dernière passe : **29/29 vues OK**, **9/9 parcours OK**, 0 échec de contraste, 0 débordement, 0 erreur console, 0 `input[type=range]`.

| Écran | Contrôle | Attendu | Constaté | Statut |
|---|---|---|---|---|
| Chat | Envoi d'un message | Message affiché, réponse streamée, Stop visible pendant le flux puis masqué | Idem (parcours `chat-envoi-et-streaming`) | OK |
| Chat | Rendu Markdown / code / LaTeX / Mermaid | Rendu sans HTML brut | Rendu vérifié (tests Vitest Markdown) | OK |
| Chat | Télécharger un message | Fichier nommé correctement dans Téléchargements | Commande `save_download` + tests | OK |
| Chat | Panneau Contexte (Ctrl+I) | Jauges, catégories, occupation | Ouvert/fermé, contrastes OK | OK |
| Chat | Micro / dictée | Barre d'enregistrement, progression Whisper, transcription | Composer + store Whisper (tests Vitest) ; micro réel non testé en WebView2 | Partiel |
| Chat | Lecture à voix haute | TTS système, bouton stop | SAPI backend + repli navigateur (tests Rust/Vitest) ; voix réelle non testée | Partiel |
| Mode Code | Bascule Chat/Code | Mode dédié, sidebar sessions | OK, aucun import croisé Chat/Code (test architecture) | OK |
| Mode Code | Panneau Contexte | Dossier, branche Git, instructions, fichiers inclus (ajout/retrait, introuvable), modèle, MCP actifs, jetons, niveau d'autorisation | Parcours `code-contexte-fichiers-et-envoi` + `code-context` (sombre/clair) | OK |
| Mode Code | Envoi d'un prompt | Transcript streamé, étapes repliables (lecture, écriture, modification, recherche locale/web, tâches, commandes, MCP), Stop | Parcours OK + 26 tests Rust de boucle d'agent (faux modèle scripté) ; app Tauri réelle non testée | OK |
| Mode Code | Outils de l'agent | `list_dir`, `read_file`, `glob`, `grep`, `edit_file`, `write_file`, `run_command`, `todo_write`, `web_search`, `web_fetch` + outils MCP | `tool_defs_are_complete`, `glob_grep_and_todos_are_available_without_approval`, `edit_file_requires_unique_match_and_produces_diff`, tests transcript | OK |
| Mode Code | Vue diff | Badge `+N −M` dans l'en-tête, onglet Diff (liste de fichiers, totaux, diff unifié coloré, troncature), diff persisté | Vues `code-diff` / `code-diff-light` auditées (0 échec AA), tests CodePanel + parcours | OK |
| Mode Code | Tâches | Liste `todo_write` (en cours / terminée), barre de progression, persistance `code_events` | Vue `code-taches-dark` auditée, test CodePanel, événements en direct | OK |
| Mode Code | Points de contrôle | Instantané avant chaque tour d'édition, liste, restauration confirmée (« Revenir à ce point ») | Vue `code-points-light` auditée, test Rust `checkpoint_restores_previous_file_content`, test CodePanel + parcours | OK |
| Mode Code | Volet Fichiers | Parcours des dossiers du projet, parent/actualiser, aperçu texte numéroté, édition et enregistrement (Ctrl/⌘+S), binaires refusés | Vue `code-fichiers-dark` auditée, tests Rust `dir_entries_*` et `read_and_save_text_file_roundtrip_and_confinement`, tests Vitest CodeFilesPanel, parcours | OK |
| Mode Code | Volet Terminal | Terminal interactif xterm.js (shell du dossier de travail, saisie/sortie en flux, thème par jetons) au-dessus de l'historique `run_command` | Test Rust `shell_echoes_written_command`, test Vitest CodeLiveTerminal (mock xterm), vue `code-terminal-light` auditée, parcours (xterm monté + accueil simulé) | OK |
| Mode Code | Panneau redimensionnable | Poignée `separator` ARIA (souris/clavier ←/→), largeur 240–640 px mémorisée | Test Vitest (clavier + localStorage), parcours | OK |
| Mode Code | Commentaires de diff | Numéros de ligne, commentaire inline envoyé à l'agent (file d'orientation si tour en cours), commentaire conservé sous la ligne | Tests Vitest CodePanel + CodeView (envoi `codeSend`), parcours (commentaire sur `src/demo.ts`) | OK |
| Mode Code | Sessions parallèles | Indicateur de session en cours dans la barre latérale, plusieurs sessions simultanées possibles | Backend testé (2 sessions parallèles), test Vitest (statut puis effacement), course de création corrigée | OK |
| Mode Code | Recherche locale et web | Lignes `grep`/`glob` (motif, dossier), `web_search` avec requête et sources listées (titre, domaine, extrait) | Tests CodeTranscript, `ddg_html_is_parsed_into_hits` ; réseau réel non testé ici | OK |
| Mode Code | Corrections sans interrompre | File d'orientation : correction affichée en attente, insérée au tour suivant sans arrêter l'action | Tests Rust `correction_queued_during_run_is_inserted_without_stopping`, test CodeView, parcours | OK |
| Mode Code | Refus motivé d'un outil | Refuser avec motif transmis au modèle et affiché dans la conversation | Test Rust `deny_with_message_is_given_to_the_model`, test CodeView | OK |
| Agents | Liste et test (ACP / CLI) | Cartes avec type, état installé/introuvable, commande, connexion requise ; bouton Tester (commande + authentification + poignée de main ACP, détails et sortie brute) | Parcours `agents-acp-cli-et-moteur-code` + tests Rust (faux agent ACP Node) et Vitest | OK |
| Agents | Assistant d'ajout | Modèles Rovo Dev / ACP / CLI, champs validés (identifiant, commande sans opérateur shell, arguments, variables, auth), import JSON, export sans secret, secrets dans le trousseau (`secret:<nom>`) | Tests Rust `validation`, `save_export_import`, `cli_wrapper_resolves_secret_env`, test AgentProviders | OK |
| Agents | Moteur du mode Code | Sélecteur de moteur (agent ou modèle), tag `agent:<id>` par session, réponse streamée, outils et diffs dans le transcript, permissions selon le mode | Faux agent ACP : texte, réflexion, outil + diff + plan, permission acceptée/refusée (Plan), annulation ; parcours navigateur OK ; agent réel (acli/Rovo Dev) non testé sur la machine | OK |
| Mode Code | Modes de permission | Manuel / Accepter les modifs / Plan / Auto / Bypass ; Plan refuse écriture/commandes ; Auto demande pour commandes dangereuses ; Bypass confirmé | `policy_for` + `is_dangerous_command` (tests Rust), UI + confirmation Bypass (Vitest), parcours `code-contexte` | OK |
| Modèles | Hubs Hugging Face / ModelScope | Recherche, dépôts, GGUF (parties regroupées), téléchargement avec taille, pause/reprise/annulation, import, charger | Parcours `hub-telechargement-pause-charger` OK (réseau réel non testé) | OK |
| Modèles | Ollama | Liste des installés (taille, famille, quantization), pull avec pause/reprise | Vue `models` auditée ; requêtes réelles non testées ici | Partiel |
| Modèles | LM Studio | Scan des dossiers, import d'un dossier au choix | Vue auditée + tests Vitest | OK |
| Modèles | Import local | Explorateur natif fichier/dossier, analyse, chargement llama-server | UI + commande `read_font_file`/dialog ; dialogue natif non cliqué ici | Partiel |
| MCP | Catalogue | Serveurs prêts, champs requis, installation 1 clic, test auto | Parcours `mcp-catalogue-et-exemple` OK | OK |
| MCP | Installés | État, erreur encadrée, Tester, outils repliables, suppression | Audit `mcp` OK ; serveur MCP réel testé en Rust (npx filesystem) | OK |
| MCP | Ajout manuel | Assistant 5 étapes, exemple prérempli, import JSON | Parcours OK, formulaire prérempli vérifié | OK |
| Intégrations | Cartes modulaires | Recherche, catégories, état, Tester | Parcours `integrations-fournisseur-personnalise` OK | OK |
| Intégrations | Fournisseur personnalisé | Ajout sans code, test endpoint, clé non enregistrée | Parcours OK + test Vitest | OK |
| Apparence | Thème, palettes, accent | 12 palettes + personnalisées, aperçu direct, AA partout | Audit 19 vues, 0 échec de contraste ; test CSS des 12 palettes × 2 thèmes | OK |
| Apparence | Taille du texte | Stepper −/+ en px + préréglages, `--font-size` mis à jour | Parcours : 14→15 px, préréglage 16 px | OK |
| Apparence | Animations / densité | Bascule `data-motion`, respect reduced-motion | Parcours + CSS | OK |
| Apparence | Polices personnalisées | Import woff2/woff/ttf/otf, utiliser/supprimer, FontFace | Rust + Vitest ; rendu FontFace réel non testé dans WebView2 | Partiel |
| Voix | Débit, voix, test | Stepper ×, liste des voix, test sans erreur | Parcours `voix-debit-sans-curseur` (322 voix Edge) ; SAPI réel non testé | Partiel |
| Voix | Source de dictée | Local (Whisper WASM) ou API compatible OpenAI | UI + tests ; téléchargement réseau réel non testé | Partiel |
| Serveur local | État, port, jeton, CORS | Démarrage à chaud, jeton affiché une fois | Testé en Rust (`confluo-server`) + app Tauri lancée (HTTP 200 sur /v1/models) | OK |
| Diagnostics | Journal des requêtes | 50 dernières requêtes redactées (Chat/Code/passerelle), test provider, copie curl masquée, effacer | Parcours `diagnostics-journal-et-test-provider` + 5 tests Vitest + test store | OK |
| Réglages | Parité fr/en | Toutes les clés présentes, aucune chaîne en dur | `src/i18n/i18n.test.ts` | OK |
| Coque | Chevauchement horizontal | Aucun débordement à 1280×860 | 0 sur les 19 vues (infobulles corrigées) | OK |

## Écarts restants (hors périmètre vérifiable ici)

- Passe interactive dans l'app Tauri réelle : boîtes de dialogue natives, FontFace dans WebView2, TTS SAPI, vrais téléchargements GGUF/Whisper (réseau shell bloqué dans l'environnement d'audit).
- Références visuelles `docs/reference/claude-desktop/` désormais fournies (7 captures + `demo.mp4`) ; comparaison image à image pas encore menée sur tous les écrans.
- Refonte profonde décrite par `hub-code-mode` : faits = transcript, approbations, contexte, panneau à onglets (diff, tâches, points de contrôle), outils d'exploration/édition/recherche web, file d'orientation, refus motivé, fournisseurs d'agents ACP / CLI (Rovo Dev, enveloppe de commande). **Restent à faire** : PTY complet (redimensionnement réel, programmes plein écran type vim/top), vérification dans l'app Tauri réelle.
- Agents externes réels : le client ACP et l'enveloppe CLI sont testés contre un faux agent ACP (Node) et des commandes Node ; `acli` (Rovo Dev) n'est pas installé sur la machine de dev, donc la connexion réelle à Rovo Dev reste à vérifier chez l'utilisateur.
