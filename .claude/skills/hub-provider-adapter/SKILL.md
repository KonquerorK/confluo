---
name: hub-provider-adapter
description: Conception et implémentation des adapters de providers IA (OpenAI, Anthropic, Gemini, OpenRouter, Ollama, LM Studio, provider générique OpenAI-compatible) derrière le trait Provider de Hub. À utiliser dès qu'on ajoute, modifie, teste ou débogue un provider, le format interne de messages, le streaming, les tool calls, les erreurs provider ou la détection de capacités, même si l'utilisateur dit seulement "ajoute le support de X".
---

# Adapters de providers

## Principe
Un seul trait `Provider`, un seul format interne. Chaque adapter traduit **vers** et **depuis** ce format. Rien de spécifique à un provider ne doit fuiter dans `core`, `server` ou l'UI.

## Avant de coder
1. Vérifier la doc **actuelle** du provider avec Context7 (endpoints, champs, en-têtes de version, format SSE). Ne rien écrire de mémoire.
2. Lire le trait dans `core/src/provider.rs` et un adapter existant du même type.

## Contrat du trait
- `list_models` : dynamique, avec capacités par modèle (vision, tools, json mode, reasoning, contexte max) quand le provider les donne ; sinon table de repli versionnée.
- `chat` / `chat_stream` : `chat_stream` renvoie un `Stream<Item = Result<ChatChunk, ProviderError>>`. Un chunk = delta de texte, delta de raisonnement, delta de tool call, usage, ou fin (`finish_reason`).
- `embeddings` : optionnel, `Err(Unsupported)` sinon.
- `validate` : appel peu coûteux (ex. liste des modèles) pour tester la clé.

## Format interne
Rôles `system|user|assistant|tool`. Contenu = liste de blocs (`text`, `image`, `tool_use`, `tool_result`, `thinking`). Usage = `{input_tokens, output_tokens, cached?}`.

## Pièges connus par famille
- **OpenAI-compatible** : beaucoup de variantes. Tolérer les champs manquants (`usage` absent en stream, `delta.content` null), `finish_reason` variable, `[DONE]` final. Un seul adapter générique paramétré (base URL, en-têtes, chemin) couvre la majorité ; ajouter des "quirks" par provider plutôt que dupliquer.
- **Anthropic** : format `messages` propre (`system` séparé, blocs de contenu, événements SSE typés), en-tête de version obligatoire, `max_tokens` obligatoire. Vérifier les noms d'événements et les blocs de thinking dans la doc.
- **Gemini** : rôles et `parts` différents, tools sous forme de `functionDeclarations`, schéma JSON restreint. Vérifier la doc courante.
- **Ollama** : API native (`/api/chat`) en NDJSON, pas SSE ; l'endpoint OpenAI-compatible existe aussi mais la native donne plus de métadonnées.
- **Tool calls en stream** : les arguments arrivent en fragments JSON. Accumuler par index, ne parser qu'à la fin.

## Streaming
- `reqwest` + `eventsource-stream` (SSE) ou lecture de lignes (NDJSON).
- Annulation : le drop du stream doit annuler la requête HTTP. Tester.
- Timeout de connexion court, timeout d'inactivité entre chunks, pas de timeout global sur un stream.

## Erreurs
`ProviderError` typé : `Auth`, `RateLimited{retry_after}`, `QuotaExceeded`, `ModelNotFound`, `ContextTooLong`, `Network`, `Upstream{status, body_redacted}`, `Unsupported`, `Cancelled`. Les messages affichés à l'utilisateur sont en français et actionnables. **Redacter** clés et tokens dans toute erreur loguée.

## Tests (TDD)
- `wiremock` : réponse normale, stream normal, stream coupé, 401, 429 avec `Retry-After`, tool call fragmenté, usage absent.
- Un test de contrat commun exécuté sur **tous** les adapters (même scénarios, mêmes assertions sur les `ChatChunk`).

## Ajouter un provider : checklist
- [ ] Doc vérifiée via Context7
- [ ] Mapping messages aller/retour
- [ ] Stream + annulation
- [ ] Capacités déclarées
- [ ] Erreurs typées + redaction
- [ ] Tests wiremock + test de contrat
- [ ] Entrée dans l'UI de gestion des providers
