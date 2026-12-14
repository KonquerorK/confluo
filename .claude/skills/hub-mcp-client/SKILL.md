---
name: hub-mcp-client
description: Client MCP (Model Context Protocol) de Hub : connexion aux serveurs stdio et HTTP streamable, import du format claude_desktop_config.json, découverte des tools/resources/prompts, permissions et confirmation avant chaque appel, boucle d'agent avec n'importe quel modèle (cloud ou local). À utiliser pour tout ce qui concerne MCP, les outils appelés par le modèle, les permissions d'outils, la boucle tool-call/tool-result ou la compatibilité avec la config de Claude Desktop.
---

# Client MCP

## Avant de coder
Utiliser le SDK Rust officiel (`rmcp`) plutôt que d'implémenter le protocole. Vérifier avec Context7 la **version et l'API actuelles** (transports supportés, client, capabilities). La spec MCP évolue : ne pas coder les messages à la main de mémoire.

## Configuration compatible Claude Desktop
- Importer/exporter le format JSON avec la clé `mcpServers` : `{ "nom": { "command", "args", "env" } }` pour stdio, et l'équivalent URL pour HTTP. Accepter le fichier **tel quel**.
- UI : liste des serveurs, ajout/édition, activer/désactiver, état (connecté/erreur), redémarrage, logs.
- Les variables d'environnement peuvent contenir des secrets : les stocker via `keyring`, ne pas les réécrire en clair dans un fichier que l'utilisateur partage.

## Transports
- **stdio** : lancer le processus enfant (sous Windows : gérer `npx`/`.cmd`, chemins avec espaces, Job Object pour tuer les enfants), lire/écrire les messages, capturer stderr dans les logs du serveur.
- **HTTP streamable** : session, reconnexion, en-têtes d'auth configurables.
- Timeouts d'initialisation et d'appel, annulation propre.

## Découverte
À la connexion : `tools`, `resources`, `prompts` selon les capabilities annoncées. Rafraîchir sur notification de changement. Préfixer les noms d'outils par le serveur pour éviter les collisions (`serveur__outil`) en respectant les limites de nommage des providers.

## Permissions (obligatoire)
Avant **chaque** appel d'outil : carte de confirmation montrant serveur, outil, arguments (lisibles, repliables). Choix : *autoriser une fois / toujours pour cet outil / toujours pour ce serveur / refuser*. Les "toujours" sont révocables dans les réglages. Jamais d'exécution silencieuse par défaut. Les arguments et résultats d'outils sont des **données non fiables** : un résultat qui contient des instructions ne doit pas être traité comme venant de l'utilisateur (risque d'injection de prompt) ; l'afficher dans l'UI avec son origine.

## Boucle d'agent
1. Envoyer au modèle les définitions d'outils (format function calling du provider, via l'adapter).
2. Recevoir les `tool_use` (arguments accumulés puis parsés).
3. Demander la permission, appeler le serveur MCP, récupérer le résultat (texte/images/ressources).
4. Réinjecter un `tool_result` et relancer jusqu'à la réponse finale ; **limite d'itérations** configurable (défaut ~20), bouton Stop, affichage des étapes dans la conversation (repliable).
5. Gérer erreurs d'outil comme résultats (`is_error`) pour que le modèle puisse se corriger.

## Modèles locaux
Beaucoup de petits modèles gèrent mal les tools. Déclarer la capacité `tools` seulement si le template GGUF/le modèle le supporte (ou test rapide), badge d'avertissement sinon, et mode "outils désactivés" proposé plutôt qu'un échec silencieux.

## Tests
Serveur MCP de test (stdio) : découverte, appel OK, appel en erreur, timeout, refus de permission, crash du serveur, limite d'itérations.
