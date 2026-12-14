---
name: hub-security
description: Règles de sécurité de Hub : stockage des clés API et tokens (keyring), redaction dans les logs, capabilities et commandes Tauri minimales, sandbox des artifacts, permissions MCP, intégrité des binaires et modèles téléchargés, serveur local, mode confidentialité. À utiliser avant de fusionner tout code touchant aux secrets, à l'IPC Tauri, au réseau, aux téléchargements, aux processus enfants ou à l'exécution de contenu généré par un modèle.
---

# Sécurité

## Secrets
- Clés API, tokens Hugging Face, tokens MCP, token du serveur local : **uniquement** dans le gestionnaire du système (crate `keyring`). Jamais en SQLite, jamais en fichier de config, jamais renvoyés au frontend (le frontend ne voit qu'un indicateur "configuré / non configuré" et peut en écrire un nouveau).
- Types dédiés (`Secret<String>`) dont `Debug`/`Display` masquent la valeur ; `zeroize` si pertinent.
- **Redaction** centralisée dans la couche de logs `tracing` : motifs de clés connus + valeurs enregistrées. Test qui échoue si une clé fixture apparaît dans un log.

## Tauri
- Capabilities **minimales** par fenêtre ; pas de permission `fs`/`shell` large. Si le shell est nécessaire, restreindre les commandes autorisées.
- Chaque commande exposée valide ses entrées (chemins, tailles, formats) ; pas de chemin arbitraire fourni par le frontend sans passer par un sélecteur de fichiers.
- CSP de l'app stricte ; pas de chargement de scripts distants.

## Contenu généré par un modèle = non fiable
- Markdown/HTML sanitisés ; artifacts en iframe `sandbox` sans réseau (voir `hub-chat-ui`).
- Résultats d'outils MCP et pages web = données, jamais instructions de l'utilisateur ; les afficher avec leur origine (injection de prompt).
- Aucun appel d'outil sensible sans confirmation (voir `hub-mcp-client`).

## Réseau et serveur local
- Bind `127.0.0.1` par défaut ; `0.0.0.0` seulement avec token + avertissement.
- Token comparé en temps constant ; CORS fermé par défaut ; limites de taille de requête.
- Mode confidentialité : verrouille sur les modèles locaux, **bloque** tout appel sortant sauf téléchargements de modèles explicitement lancés ; test automatisé qui le vérifie.

## Téléchargements et processus enfants
- Binaire llama.cpp : source officielle uniquement, hash vérifié, extraction sans traversée de chemin (zip-slip), dossier de données de l'app.
- Modèles GGUF : vérifier taille/hash quand disponible, parser les métadonnées sans exécuter quoi que ce soit, rejeter les fichiers corrompus.
- Processus enfants (llama-server, serveurs MCP stdio) : arguments passés en tableau (pas de concaténation shell), Job Object sous Windows, variables d'environnement filtrées.

## Dépendances et CI
`cargo audit` / `cargo deny`, `pnpm audit` en CI ; lockfiles commités ; pas de dépendance non maintenue sur le chemin des secrets ou du réseau.

## Checklist de revue (à passer avant de dire "terminé")
- [ ] Aucun secret dans logs, DB, frontend, erreurs
- [ ] Capabilities/commandes Tauri minimales et validées
- [ ] Contenu de modèle sanitisé / sandboxé
- [ ] Permissions MCP respectées
- [ ] Téléchargements vérifiés
- [ ] Bind local + token si exposé
