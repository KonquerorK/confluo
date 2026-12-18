# Changelog

Toutes les évolutions notables de Confluo. Format inspiré de Keep a Changelog ; versionnement par lot (branche `feat/v2-lots`).

## [2.0 — branche feat/v2-lots] — 2026-12-18

### Corrigé (bloquants)
- **URLs par format** : normalisation dans `providers/src/config.rs` (OpenAI/OpenAI-compatible un seul `/v1`, free-pi ajouté si absent ; Anthropic sans `/v1` ; Ollama sans `/api`) ; `http::join` ne répète plus le dernier segment ; erreurs « Modèle introuvable : Unknown path » corrigées.
- **Streaming cloud** : en-tête `Accept: application/json, text/event-stream`, nouvel essai sans `stream_options` si 400, réponse JSON complète rejouée en chunks (OpenAI-compatible et Anthropic) → rendu progressif et bouton Stop sur tous les clouds.
- **Téléchargement du code généré** : nom et extension corrects (`script.py`, `script.sh`…), commande Tauri `save_download` (dossier Téléchargements, webview), clés i18n manquantes.
- **Lecture des fichiers** : xlsx/xls/xlsm/ods (SheetJS à la demande), csv, txt (encodages UTF-8/UTF-16/Windows-1252), docx (ZIP + XML), pdf (FlateDecode, détection chiffré/scanné), dossiers ; les fichiers ignorés sont nommés avec la raison.
- **Voix** : lecture des réponses par TTS Windows SAPI (`tts_list_voices`/`tts_speak`/`tts_stop`), dictée locale Whisper ONNX WASM par défaut (`transcribeSource: "local"`, téléchargement avec progression) ou endpoint `/audio/transcriptions`, « Tester la voix » avec message d'erreur réel.
- **Chemins Windows** : préfixe verbatim `\\?\` retiré avant affichage/stockage (`paths.rs`).
- **i18n** : clés `hubs.search`, `message.download` manquantes ; test de parité fr/en et de clés utilisées.
- **Contrastes AA** : jeton `--accent-text` calculé (≥ 5:1), `--c-faint`/`--c-ok`/`--c-warn`/`--c-danger` ajustés sur les 12 palettes et thèmes, couleurs de code en clair, palettes personnalisées dérivées ; test de contraste systématique.
- **Infobulles** hors survol ne créent plus de débordement horizontal.

### Ajouté
- **Modèles** : hubs Hugging Face + ModelScope (GGUF découpés regroupés), téléchargement direct avec `Range` (pause/reprise/annulation, import automatique), Ollama installés + pull avec pause/reprise, scan LM Studio + import, explorateur natif fichier/dossier (`tauri-plugin-dialog`), onglet Modèles à 4 sources.
- **MCP** : sections Installés / Catalogue (8 serveurs prêts, installation en un clic) / Ajout manuel, assistant pas à pas, exemple prêt, état + bouton Tester + outils repliables + erreurs par serveur.
- **Intégrations** : registre modulaire (une carte par fournisseur), recherche, catégories, test (config CLI, Rovo, endpoint OpenAI), fournisseur personnalisé sans toucher au code.
- **Mode Code** : panneau de contexte (dossier, branche Git, instructions projet AGENTS.md/CLAUDE.md…, fichiers inclus, modèle, outils MCP actifs, occupation de la fenêtre en jetons), injection du contexte projet dans le prompt, modes de permission `Manuel / Accepter les modifs / Plan / Auto / Bypass` (détection de commandes dangereuses).
- **Diagnostics** : onglet Réglages → Diagnostics (journal des 50 dernières requêtes Chat/Code/passerelle, redacté, test d'un provider, copie en curl avec clé masquée, effacement).
- **UI/UX** : `NumberStepper` (−/+ saisie préréglages, plus aucun curseur), import de polices personnalisées (woff2/woff/ttf/otf ≤ 1,5 Mo, FontFace), infobulles `data-tip`, animations/densité/thèmes.
- **Vérifications** : scripts `app/scripts/ui-audit.mjs` (19 vues, contrastes réels, débordements, captures) et `app/scripts/ui-flows.mjs` (7 parcours de bout en bout) ; audit `docs/audit/functional-matrix.md`.

## [1.x] — historique

- Palettes personnalisées 1–3 couleurs + 12 palettes, mode Code façon Claude Desktop (transcript repliable, activité), MCP client + serveur `confluo mcp`, import de sessions free-pi/pi/Rovo Dev, dictée/TTS, mode Code (agent, approbations), import de modèles locaux GGUF + moteur llama.cpp, serveur local compatible OpenAI, providers cloud/Anthropic/Ollama, CLI `confluo serve|models|chat|providers|alias|token|mcp`.
