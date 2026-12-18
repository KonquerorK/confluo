# Matrice fonctionnelle — Confluo v2

Audit réalisé sans modifier le comportement attendu, sur le **backend simulé** (mode `?demo`, identique au contrat IPC) avec Edge headless piloté en CDP :

- `app/scripts/ui-audit.mjs` — 21 vues (chat, mode Code + panneau Contexte, 9 onglets Réglages dont Diagnostics, thèmes sombre/clair, palettes minuit/sable) : contenus attendus, absence de curseur, débordement horizontal, **contrastes WCAG calculés sur le DOM rendu** (1 723 textes échantillonnés), erreurs console, captures dans `docs/audit/after/`.
- `app/scripts/ui-flows.mjs` — 8 parcours réels de bout en bout (clics, saisies, streaming, progression, test de fournisseur).
- Tests : Rust workspace (149 tests dont 59 desktop), Vitest (121 tests / 30 fichiers), `cargo fmt --check`, `cargo clippy -D warnings`, `tsc --noEmit`, `eslint`, `vite build`.

Résultat de la dernière passe : **21/21 vues OK**, **8/8 parcours OK**, 0 échec de contraste, 0 débordement, 0 erreur console, 0 `input[type=range]`.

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
| Mode Code | Envoi d'un prompt | Transcript streamé, étapes repliables, Stop | Parcours OK (backend simulé) ; agent réel non testé en Tauri | Partiel |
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
- Références visuelles `docs/reference/claude-desktop/` non fournies (dossier vide) : le design suit les principes du skill sans comparaison image à image.
- Refonte profonde décrite par `hub-code-mode` (sessions parallèles, volets déplaçables terminal/diff/fichiers, points de contrôle, ACP Rovo Dev) : partiellement couverte (transcript, approbations, contexte) ; reste planifiée.
