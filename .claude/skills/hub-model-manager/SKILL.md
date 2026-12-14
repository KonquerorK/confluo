---
name: hub-model-manager
description: Gestionnaire de modèles locaux de Hub : recherche et téléchargement de modèles GGUF depuis Hugging Face (reprise, hash, gated, multi-parts), import de modèles Ollama existants sans duplication, pull Ollama, parsing des métadonnées GGUF, recommandation de quantization selon la RAM/VRAM, stockage et suppression. À utiliser pour tout travail sur le catalogue de modèles, le téléchargeur, l'import Ollama, le format GGUF ou la détection matériel.
---

# Gestionnaire de modèles

## Vérifier avant de coder
Confirmer avec Context7 / docs officielles : endpoints actuels de l'API Hub Hugging Face (liste de modèles filtrée par `gguf`, arborescence de fichiers d'un repo, URL de téléchargement `resolve`), format des manifests Ollama, spécification GGUF. Ne pas supposer de champs.

## Hugging Face
- **Recherche** : API Hub, filtre `gguf`, tri (téléchargements, likes, récent), pagination, debounce côté UI.
- **Fiche** : README (rendu Markdown, nettoyé), liste des fichiers avec taille, quantization déduite du nom (Q4_K_M, Q5_K_M, Q8_0, IQ…), fichiers `mmproj` à part.
- **Recommandation** : choisir la plus grosse quantization qui tient dans `VRAM disponible` (ou RAM si CPU) avec marge pour le KV cache. Afficher "tient / limite / trop gros".
- **Téléchargement** : reprise via `Range`, écriture dans un fichier `.part`, renommage atomique à la fin, vérification du SHA256 quand l'info est fournie, progression/vitesse/ETA, pause/annulation, file d'attente (1-2 en parallèle), GGUF découpés (`-00001-of-0000N`) téléchargés ensemble.
- **Auth** : token HF dans `keyring` ; gestion des repos **gated** (message clair : accepter les conditions sur le site, puis réessayer) ; ne jamais loguer le token.
- **Entrées alternatives** : URL `huggingface.co/...`, identifiant `hf.co/owner/repo:quant`, glisser-déposer d'un `.gguf` local.

## Import Ollama (sans duplication)
- Localiser le dossier de modèles : variable `OLLAMA_MODELS` si définie, sinon l'emplacement par défaut de l'OS.
- Lire les **manifests** (JSON), retrouver la couche de type "model" et son digest, résoudre le **blob** correspondant : c'est un GGUF utilisable directement par llama.cpp. Lire aussi les couches template/params pour pré-remplir les réglages.
- Référencer le blob **en place** (lien dans le registre Hub), ne jamais le copier ni le supprimer sans confirmation explicite.
- **Pull Ollama** depuis l'app : via l'API d'un Ollama installé (progression en stream) ; sinon proposer Hugging Face.

## Métadonnées GGUF
Parser l'en-tête et la table de métadonnées **sans charger les tensors** : architecture, nombre de paramètres, contexte d'entraînement, quantization, template de chat, tokens spéciaux. Utiliser une crate existante si elle est fiable (à vérifier), sinon parseur minimal testé sur fixtures. Refuser proprement les fichiers corrompus ou tronqués (taille attendue vs réelle).

## Registre local (SQLite)
Table `models` : id, nom d'affichage, source (`hf|ollama|file`), chemin, taille, quantization, architecture, contexte max, capacités (`vision`, `tools`, `reasoning`), `mmproj` associé, date, dernière utilisation. Scan au démarrage pour détecter fichiers supprimés hors de l'app.

## Stockage
Dossier configurable (changer de disque = déplacement avec progression), espace libre vérifié **avant** un téléchargement, suppression propre avec confirmation et taille libérée affichée.

## Matériel (`hardware`)
CPU (cœurs, AVX2/AVX512), RAM totale/libre, GPU(s) et VRAM totale/libre (NVIDIA via NVML ou `nvidia-smi`, autres via Vulkan/API OS). Dégrader gracieusement si la détection échoue : demander à l'utilisateur plutôt que d'estimer en silence.

## Tests
- Téléchargeur : serveur HTTP de test qui coupe en plein transfert → reprise correcte, hash vérifié, `.part` nettoyé.
- Import Ollama : dossier fixture avec manifests/blobs.
- GGUF : fixtures valides, tronqués, multi-parts.
