---
name: hub-local-engine
description: Moteur d'inférence local de Hub basé sur le sidecar llama.cpp (llama-server) : téléchargement du bon binaire selon le matériel (CUDA, Vulkan, Metal, CPU), lancement, health check, chargement/déchargement des modèles GGUF, multi-modèles, paramètres d'exécution, vision (mmproj), embeddings, annulation. À utiliser pour tout ce qui touche à l'exécution locale de modèles, au sidecar, à la VRAM, aux flags llama-server ou aux crashs du moteur.
---

# Moteur local (llama.cpp sidecar)

## Règle d'or
**Ne jamais réimplémenter l'inférence.** On pilote `llama-server`, qui expose une API compatible OpenAI. L'adapter du moteur est donc presque l'adapter générique ; le travail de ce skill est le **cycle de vie**.

## Avant de coder
Vérifier avec Context7 / la doc llama.cpp **actuelle** : noms exacts des flags de `llama-server`, format des releases (noms d'assets par OS/backend), endpoint de santé, support multimodal. Les flags changent entre versions : ne rien coder de mémoire.

## Binaire
- Télécharger dans le dossier de données de l'app (pas dans le dossier d'installation, souvent en lecture seule), jamais en bundle statique unique pour tous les GPU.
- Choisir l'asset selon : OS/arch, GPU détecté (NVIDIA → CUDA si driver compatible, sinon Vulkan ; AMD/Intel → Vulkan ; macOS → Metal ; sinon CPU avec détection AVX2/AVX512).
- Vérifier l'intégrité (hash publié ou taille + signature si dispo), extraire, marquer exécutable, tester avec `--version`.
- Garder la version pinnée dans la config ; mise à jour explicite par l'utilisateur, avec retour arrière possible.

## Cycle de vie
- **Un processus `llama-server` par modèle chargé** (simple, isolé, déchargement propre). Port aléatoire sur `127.0.0.1`, clé d'API interne aléatoire.
- États : `Stopped → Starting → Loading → Ready → Idle → Stopping`, plus `Failed`. Exposés à l'UI par événement Tauri.
- Health check en boucle jusqu'à `Ready` (timeout généreux : un gros modèle charge lentement), progression si disponible.
- Déchargement après inactivité (configurable, défaut ~10 min), LRU si la mémoire est insuffisante pour un nouveau modèle.
- À la fermeture de l'app : arrêt propre (signal, puis kill après délai). Sous Windows, utiliser un **Job Object** pour que les enfants meurent avec le parent même en cas de crash.
- Redémarrage automatique limité (backoff) si le processus plante ; après N échecs, `Failed` avec la fin des logs.

## Paramètres par modèle
Contexte, couches GPU, threads, batch/ubatch, flash attention, type du KV cache, mmap/mlock, template de chat (auto depuis le GGUF, surchargeable), sampling par défaut. Valeurs **auto** calculées depuis le matériel + métadonnées GGUF ; UI avancée pour surcharger. Sauvegarde en profils.

## Calcul d'ajustement mémoire
Estimer : taille des poids + KV cache (selon contexte et type) + marge. Si ça ne tient pas en VRAM : réduire les couches GPU, proposer une quantization plus petite ou un contexte réduit, **avant** de lancer. Message clair plutôt qu'un OOM.

## Vision et embeddings
- Vision : GGUF + fichier `mmproj` appairé ; détecter, appairer automatiquement, déclarer la capacité `vision`.
- Embeddings : instance dédiée en mode embeddings, exposée par `/v1/embeddings`.

## Annulation et logs
- Déconnexion du client / bouton Stop → fermer la connexion vers `llama-server` (il stoppe la génération).
- Capturer stdout/stderr dans un tampon circulaire consultable dans l'UI, **sans** y laisser de chemins ou prompts sensibles dans les logs persistants.

## Tests
- Faux `llama-server` (petit binaire ou serveur axum de test) pour tester le cycle de vie, les timeouts, les crashs, l'arrêt propre.
- Test manuel guidé avec un petit GGUF (~0,5B) sur CPU, vérifié avec tauri-mcp-cli.
