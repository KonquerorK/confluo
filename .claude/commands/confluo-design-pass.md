---
description: Passe de revue design sur les fichiers modifiés (web-design-guidelines + design-reviewer + tests d'alignement)
argument-hint: [dossier ou fichiers, défaut : fichiers modifiés depuis le dernier commit]
---

Revue de design sur : $ARGUMENTS (à défaut, les fichiers UI modifiés depuis le dernier commit).
1. Lance le skill **`web-design-guidelines`** sur ces fichiers ; corrige chaque constat `fichier:ligne` pertinent ; note les constats écartés (avec la raison) dans `docs/audit/design-review.md`.
2. Capture l'app avec `tauri-mcp-cli` (Chat et Code, clair et sombre, panneau ouvert/fermé) dans `docs/audit/after/` et compare avec `docs/reference/`.
3. Exécute le test d'alignement de `hub-code-panel` (centre de colonne, composer sans contact avec le panneau) aux largeurs 1100/1366/1600/1920/2560.
4. Lance l'agent **`design-reviewer`** ; applique ses 5 changements prioritaires ; relance les captures.
5. Vérifie : aucune couleur ni chaîne en dur, icônes d'un seul jeu, toutes les transitions via les tokens de mouvement, `prefers-reduced-motion`.
Rends un tableau OK/KO ; ne conclus pas tant qu'il reste un KO.
