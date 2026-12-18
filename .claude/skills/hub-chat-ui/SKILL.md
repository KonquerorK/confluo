---
name: hub-chat-ui
description: Comportement de l'interface de chat de Confluo (hors visuel, voir hub-design-system) : sidebar, streaming, rendu Markdown/LaTeX/code, arbre de versions, raisonnement repliable, pièces jointes, Projects, Artifacts sandboxés, sélecteur de modèle, comparaison côte à côte, séparation stricte Chat/Code. À utiliser pour la logique et l'état du frontend de conversation, le rendu des messages et les artifacts.
---

# UI de chat (v2)

Le **visuel** (typographie, couleurs, espacements, mouvement) est défini par `hub-design-system`, `hub-theming` et `hub-composer`. Ce skill couvre le comportement.

## Séparation stricte Chat / Code
- Deux **modes** distincts : routes, stores, tables SQLite et composants **séparés** (`chat_*` et `code_*`). Partagé uniquement : providers, modèles, thèmes, réglages, composants de rendu bas niveau (Markdown, code).
- Le chat n'affiche **aucun** composant du mode Code (cartes d'outils de fichiers, diff, permissions de dossier) ; le mode Code n'affiche ni Projects ni artifacts de chat.
- Bascule via le contrôle segmenté de la sidebar ; chaque mode garde son état (dernière conversation/session, brouillon, position de défilement). Une génération en cours dans un mode continue si on change de mode.
- Test automatisé : aucun import croisé entre `features/chat` et `features/code` (règle de lint), et test d'intégration qui vérifie l'absence des composants de l'autre mode.

## Streaming et état
- Flux par **Channel Tauri** (ou événements enregistrés avant l'invocation) ; un événement typé par chunk (`Started | Delta | Reasoning | ToolCall | Error | Finished`). Voir `hub-bugfix-playbook` pour les pièges d'annulation.
- Les deltas sont mis en tampon et appliqués par `requestAnimationFrame` ; jamais un `setState` par token.
- Jeton d'annulation **neuf par génération**.
- Auto-scroll intelligent (suit le flux sauf si l'utilisateur a remonté ; bouton "↓ Nouveau contenu").

## Messages
- **Arbre** (`parent_id`) : éditer/régénérer crée un frère, navigation `< 2/3 >`, branche active mémorisée.
- Rendu : Markdown GFM, KaTeX, tableaux, code avec copier, Mermaid ; HTML toujours sanitisé.
- Raisonnement : bloc repliable "Réflexion" (voir `hub-code-mode` pour l'animation), durée affichée.
- Appels d'outils MCP : lignes repliables (serveur, outil, arguments, résultat, statut).
- Changement de modèle en cours de conversation autorisé et indiqué dans le fil.

## Titres automatiques
Après la première réponse, générer un titre court (3–6 mots) via un modèle léger configurable ou, à défaut, les premiers mots nettoyés ; modifiable ; jamais "hello" brut sans traitement.

## Projects, Artifacts, comparaison
- Projects : instructions + fichiers, hérités par les conversations du projet.
- Artifacts : panneau latéral, aperçu en **iframe `sandbox`** sans `allow-same-origin`, CSP stricte, sans réseau ni accès à Tauri, `postMessage` validé.
- Comparaison 2–3 modèles : colonnes en streaming parallèle, métriques (premier token, tokens/s), "continuer avec cette réponse".

## États à ne pas oublier
Aucun modèle configuré (onboarding), téléchargement en cours, modèle en chargement (progression), VRAM insuffisante, provider hors ligne, quota, mode confidentialité actif. Chaque erreur : message humain + détail repliable + action.

## v3 : compléments
- **Primitives de chat** : évaluer `assistant-ui` (fil, composer, actions, branches, interfaces d'outils) par un spike, derrière une couche d'adaptation vers le store SQLite existant ; repli shadcn + Cilo (`message`, `message-scroller`) — voir `hub-external-skills`.
- **Mise en page** : une colonne centrale unique partagée par le fil et le composer ; panneaux en cartes flottantes — voir `hub-design-system` et `hub-code-panel`.
- **Mouvement et icônes** : voir `hub-motion-reactivity` (icônes Phosphor, micro-interactions, performance).
