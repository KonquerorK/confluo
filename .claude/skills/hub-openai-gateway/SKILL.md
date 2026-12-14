---
name: hub-openai-gateway
description: Serveur local axum de Hub exposant une API compatible OpenAI (/v1/chat/completions avec SSE, /v1/models, /v1/embeddings) et optionnellement compatible Ollama, avec routage, fallback, retries, alias de modèles, auth locale et suivi d'usage. À utiliser pour tout travail sur le serveur local, le routeur, le nommage source/modèle, le streaming SSE côté serveur, les alias, les logs de requêtes ou la compatibilité avec des clients tiers.
---

# Gateway local compatible OpenAI

## Rôle
N'importe quel outil qui sait parler à OpenAI (éditeurs, scripts, agents) doit fonctionner en pointant sur `http://127.0.0.1:<port>/v1`. Le gateway choisit le provider/modèle, traduit, et renvoie du format OpenAI.

## Endpoints
- `POST /v1/chat/completions` : stream (`text/event-stream`, `data: {...}\n\n`, fin `data: [DONE]`) et non-stream ; tools, `response_format`, vision (`image_url`), `stream_options.include_usage`.
- `GET /v1/models` : tous les modèles disponibles, id au format `source/modèle` + alias.
- `POST /v1/embeddings`.
- Optionnel (désactivé par défaut, port propre) : `/api/chat`, `/api/generate`, `/api/tags` pour les clients Ollama. Si le port d'Ollama est déjà pris, ne pas échouer : désactiver et le signaler.
- `GET /health`.

## Résolution du modèle
1. Alias (`fast`, `smart`, `local`) → liste ordonnée de cibles.
2. `source/modèle` → provider + modèle.
3. Nom nu → chercher dans les modèles locaux, sinon erreur claire `model_not_found` (format d'erreur OpenAI).

## Fallback et retries
- Retry avec backoff exponentiel + jitter sur 429/5xx/réseau, respecter `Retry-After`.
- Fallback sur la cible suivante **uniquement avant le premier chunk envoyé au client**. Une fois le stream commencé, on ne bascule pas : on termine proprement avec une erreur.
- Ne jamais retenter sur 401/400.

## Sécurité
- Bind `127.0.0.1` par défaut. Écouter sur `0.0.0.0` exige un token et un avertissement dans l'UI.
- Token local optionnel (`Authorization: Bearer`), comparé en temps constant.
- CORS fermé par défaut, liste d'origines configurable (utile pour des apps web locales).
- Limiter la taille du body, valider le JSON, ne jamais loguer le contenu des prompts par défaut (option explicite).

## Streaming côté serveur
- `axum::response::sse` ou corps `Body::from_stream`.
- Détecter la déconnexion client → annuler la requête amont (et côté engine, stopper la génération).
- Heartbeat (commentaire SSE) si le premier token est long (chargement du modèle local).

## Suivi
Table `requests` : horodatage, source, modèle, tokens in/out, latence, statut, erreur redactée. Coût estimé via table de prix versionnée et marquée "estimation".

## Tests
Tests d'intégration avec un faux provider : stream complet, annulation client, fallback avant/après premier chunk, alias, auth, format d'erreur OpenAI. Vérifier avec un vrai client OpenAI (SDK) en CI si possible.
