---
name: hub-release
description: Build, packaging et publication de Hub : CI GitHub Actions (Windows, clippy, rustfmt, tests, lint, typecheck, audit), installeur MSI/NSIS, signature, updater Tauri, versions, changelog, release. À utiliser pour la CI, l'empaquetage, la signature de code, les mises à jour automatiques, la gestion des versions ou tout problème de build Windows/macOS/Linux.
---

# Release et CI

## Vérifier avant de coder
Doc **actuelle** de Tauri 2 (bundler, updater, signature) et des actions GitHub utilisées, via Context7. Les options de config et noms de plugins ont changé entre versions : ne rien écrire de mémoire.

## CI (GitHub Actions)
Jobs : `rust` (fmt, clippy `-D warnings`, tests workspace, cache cargo), `frontend` (install, lint, typecheck, tests), `audit` (cargo audit/deny, pnpm audit), `build-windows` (bundle MSI/NSIS, artefacts). macOS/Linux en matrice optionnelle plus tard. Cache cargo + pnpm. Jamais de secrets dans les logs.

## Packaging
- Windows d'abord : installeur NSIS ou MSI, per-user par défaut (pas besoin d'admin), icône, métadonnées, raccourci, désinstalleur propre qui propose de **conserver ou supprimer** les modèles téléchargés.
- Le binaire llama.cpp n'est **pas** dans l'installeur : téléchargé à la demande (voir `hub-local-engine`). Un petit build CPU embarqué en option pour un premier lancement hors-ligne.

## Signature
- Signature de code Windows (certificat), sinon avertissement SmartScreen : documenter. Ne jamais commiter de certificat ni de clé privée ; passer par les secrets du CI.
- Clé de signature de l'updater Tauri : générée une fois, **clé privée hors dépôt**, clé publique dans la config.

## Mises à jour
Plugin updater Tauri avec manifeste signé hébergé (GitHub Releases), vérification de signature obligatoire, changelog affiché, installation au prochain redémarrage, canal stable/bêta.

## Versions et changelog
SemVer, Conventional Commits, `CHANGELOG.md` généré/maintenu, tag `vX.Y.Z` déclenche la release. Migrations SQLite versionnées et testées sur une base de la version précédente.

## Checklist de release
- [ ] CI verte, audit sans critique
- [ ] Migrations testées depuis la version précédente
- [ ] Installeur testé sur Windows propre (VM)
- [ ] Désinstallation + conservation des modèles vérifiées
- [ ] Mise à jour depuis la version N-1 testée
- [ ] Changelog et notes de version
