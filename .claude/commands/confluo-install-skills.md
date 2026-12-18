---
description: Vérifie puis installe (seulement ce qui manque) les skills et outils de design externes pour Confluo
---

Applique `hub-external-skills` section 0 : **vérifie d'abord** ce qui est déjà installé, sans rien modifier :
1. Liste `.claude/skills/` et `~/.claude/skills/` (Windows : `%USERPROFILE%\.claude\skills`), `claude mcp list`, `/plugin list`, et `npx shadcn@latest info` (lis `base`, `style`, `iconLibrary`, `registries`).
2. Produis un tableau : ressource | installée ? | où | action proposée. Ressources : skill `shadcn`, skill/MCP `cilo`, skill `web-design-guidelines`, skill `frontend-design`, MCP `context7`, MCP/plugin `tauri-mcp-cli`, registre `@cilo` dans `components.json`, bibliothèque `assistant-ui`.
3. **Signale les blocages** : si `base` vaut `radix`, Cilo ne s'installera pas (Base UI requis) ; pose la question « migrer vers Base UI sur une branche ? » (réponse par défaut : oui). Signale tout doublon (ex. skill `cilo` présent deux fois).
4. Après mon accord, installe **uniquement les manquants** avec les commandes exactes de `hub-external-skills`, commite avant tout ajout de blocs, puis re-vérifie et affiche le tableau final.
N'écrase aucun fichier existant sans me le dire.
