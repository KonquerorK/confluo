/**
 * Résolution du modèle effectif (Chat et Code) : sélection explicite, modèle
 * de la conversation, puis premier modèle disponible. Partagé par les deux
 * modes, sans dépendance à un composant.
 */
import type { ModelEntry } from "./contract";

/** Modèle local (non cloud) ; seul autorisé en mode confidentialité. */
export function isLocal(m: ModelEntry): boolean {
  return m.kind !== "cloud";
}

export function pickModel(
  models: ModelEntry[],
  candidates: (string | null | undefined)[],
  privacyMode: boolean,
): string | null {
  const allowed = models.filter((m) => !privacyMode || isLocal(m));
  for (const c of candidates) if (c && allowed.some((m) => m.id === c)) return c;
  return allowed[0]?.id ?? null;
}
