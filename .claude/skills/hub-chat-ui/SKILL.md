---
name: hub-chat-ui
description: Interface de chat de Hub, très proche de Claude Desktop : sidebar, streaming, Markdown/LaTeX/code, arbre de versions des messages, raisonnement repliable, pièces jointes, Projects, Artifacts sandboxés, sélecteur de modèle groupé par source, comparaison côte à côte, fenêtre rapide, palette de commandes, i18n fr/en. À utiliser pour tout travail sur le frontend React/TypeScript de Hub, l'état des conversations, le rendu des messages ou les artifacts, en complément de frontend-design.
---

# UI de chat (parité Claude Desktop)

Combiner avec `frontend-design` : identité visuelle sobre et dense, **pas** de template générique. Thème clair/sombre via tokens CSS.

## Architecture frontend
- React + TypeScript strict, Vite, Tailwind, shadcn/ui.
- **Zustand** : état UI (panneaux, brouillons, sélection). **TanStack Query** : données venant de Rust (conversations, modèles, providers).
- Le streaming arrive par **événements Tauri** (ou canal) : un événement par chunk avec `conversation_id`, `message_id`, `delta`. Appliquer les deltas dans un tampon et rafraîchir l'UI par `requestAnimationFrame` (pas un setState par token).
- Tout texte passe par l'i18n (fr par défaut, en).

## Modèle de données des messages : arbre
Chaque message a `parent_id` ; une conversation est un **arbre**, la vue affiche une branche. Éditer un message ou régénérer crée un frère ; navigation `< 2/3 >`. La branche active est mémorisée par nœud. Persistance SQLite côté Rust.

## Rendu
- Markdown (GFM), LaTeX (KaTeX), tableaux, blocs de code avec coloration, bouton copier, Mermaid.
- **Raisonnement** : bloc repliable "Réflexion", fermé par défaut après la fin, durée affichée.
- **Tool calls** : cartes repliables (serveur, outil, arguments, résultat), statut en cours/ok/erreur.
- Sanitiser tout HTML ; **jamais** `dangerouslySetInnerHTML` sur du contenu de modèle sans sanitation stricte.
- Auto-scroll intelligent : suit le flux sauf si l'utilisateur a remonté.

## Zone de saisie
- Sélecteur de modèle intégré, regroupé **Cloud / Local**, avec badges (vision, tools, reasoning) et état (chargé / à charger / téléchargement).
- Pièces jointes : glisser-déposer, coller une capture, images/PDF/texte ; vignettes, suppression ; extraction côté Rust. Désactiver ce que le modèle ne supporte pas, avec explication.
- Raccourcis : Entrée/Maj+Entrée configurable, Échap = stop, Ctrl+K palette de commandes.
- Changer de modèle **en cours de conversation** : autorisé, indiqué dans l'historique ("modèle changé").

## Comparaison côte à côte
2 ou 3 colonnes, même prompt, streaming parallèle, métriques par colonne (latence au premier token, tokens/s, coût estimé), "utiliser cette réponse" pour continuer la conversation avec l'une.

## Projects
Instructions personnalisées + fichiers de connaissance. Les conversations du projet héritent des instructions ; les fichiers sont inclus selon la stratégie (contexte direct si petit, sinon RAG en phase 4).

## Artifacts (sécurité critique)
- Panneau latéral pour code, HTML, SVG, Mermaid, documents ; versions, copier, télécharger.
- Aperçu dans une **iframe `sandbox`** (sans `allow-same-origin`), chargée depuis une origine distincte ou `srcdoc`, avec **CSP stricte** (`default-src 'none'`, pas de réseau, pas d'accès à l'API Tauri). Communication uniquement par `postMessage` validé.
- Le code généré par un modèle est **non fiable** : aucune route vers le système de fichiers ni les commandes Tauri.

## Fenêtre rapide et système
Fenêtre légère ouverte par raccourci global, historique commun avec l'app principale, fermeture sur Échap. Icône système, démarrage minimisé.

## États à ne pas oublier
Aucun modèle configuré (onboarding : ajouter une clé ou télécharger un modèle), téléchargement en cours, modèle en chargement (barre de progression, pas un spinner infini), VRAM insuffisante, provider hors ligne, quota dépassé, mode confidentialité actif (badge visible).

## Vérification
Après chaque écran : lancer l'app et contrôler avec **tauri-mcp-cli** (capture, interaction, streaming réel avec un faux provider). Tests composants pour le rendu Markdown et l'arbre de versions.
