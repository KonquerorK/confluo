/**
 * Palettes personnalisées : création à partir d'une, deux ou trois couleurs,
 * aperçu en direct (appliqué à toute l'interface pendant l'édition), sauvegarde
 * et suppression. La première couleur sert de couleur principale.
 */
import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  applyAppearance,
  customPalettePreview,
  DEFAULT_PALETTE,
  deriveCustomPalette,
  isHexColor,
  newCustomPaletteId,
} from "@/lib/appearance";
import type { AppearanceSettings, CustomPalette } from "@/lib/contract";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

const SUGGESTIONS = ["#3e8ef7", "#8e6cf0", "#3fb67a", "#e9a23b", "#d6409f", "#12a594"];
const MAX_PALETTES = 24;

function isLightTheme(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.theme === "light";
}

function PaletteSwatch({ colors }: { colors: [string, string, string, string] }) {
  const [bg, surface, tone2, tone3] = colors;
  return (
    <span className="relative h-8 w-14 shrink-0 overflow-hidden rounded border border-black/15" style={{ background: bg }}>
      <span className="absolute inset-y-0 right-0 w-5" style={{ background: surface }} />
      <span className="absolute bottom-1.5 left-1.5 size-2.5 rounded-full" style={{ background: "var(--accent)" }} />
      <span className="absolute bottom-1.5 left-[1.1rem] size-2.5 rounded-full" style={{ background: tone2 }} />
      <span className="absolute bottom-1.5 left-[1.85rem] size-2.5 rounded-full" style={{ background: tone3 }} />
    </span>
  );
}

export function CustomPalettes({
  a,
  set,
}: {
  a: AppearanceSettings;
  set: (patch: Partial<AppearanceSettings>) => void;
}) {
  const { t } = useTranslation();
  const list = a.customPalettes ?? [];
  const [draft, setDraft] = useState<CustomPalette | null>(null);
  const latest = useRef(a);
  latest.current = a;

  // Aperçu en direct : l'interface entière adopte le brouillon pendant l'édition.
  useEffect(() => {
    if (!draft) return;
    const base = latest.current;
    applyAppearance({
      ...base,
      palette: draft.id,
      accent: isHexColor(draft.colors[0] ?? "") ? draft.colors[0]! : base.accent,
      customPalettes: [...(base.customPalettes ?? []).filter((p) => p.id !== draft.id), draft],
    });
    return () => applyAppearance(latest.current);
  }, [draft]);

  const startNew = () =>
    setDraft({
      id: newCustomPaletteId(list),
      name: "",
      colors: [isHexColor(a.accent) ? a.accent : "#3e8ef7"],
    });

  const startEdit = (p: CustomPalette) => setDraft({ ...p, colors: [...p.colors] });

  const setColor = (i: number, value: string) => {
    const v = value.toLowerCase();
    setDraft((d) => (d ? { ...d, colors: d.colors.map((c, j) => (j === i ? v : c)) } : d));
  };

  const addColor = () =>
    setDraft((d) => {
      if (!d || d.colors.length >= 3) return d;
      const used = new Set(d.colors.map((c) => c.toLowerCase()));
      const next = SUGGESTIONS.find((c) => !used.has(c)) ?? "#3e8ef7";
      return { ...d, colors: [...d.colors, next] };
    });

  const removeColor = (i: number) =>
    setDraft((d) => (d && d.colors.length > 1 ? { ...d, colors: d.colors.filter((_, j) => j !== i) } : d));

  const draftColorsValid = !!draft && draft.colors.length >= 1 && draft.colors.length <= 3 && draft.colors.every(isHexColor);
  const canSave = !!draft && draft.name.trim().length > 0 && draftColorsValid;

  const save = () => {
    if (!draft || !canSave) return;
    const saved: CustomPalette = {
      id: draft.id,
      name: draft.name.trim().slice(0, 48),
      colors: draft.colors.map((c) => c.toLowerCase()),
    };
    const next = [...list.filter((p) => p.id !== saved.id), saved];
    set({ palette: saved.id, accent: saved.colors[0]!, customPalettes: next });
    setDraft(null);
  };

  const remove = (p: CustomPalette) => {
    const next = list.filter((x) => x.id !== p.id);
    set(p.id === a.palette ? { palette: DEFAULT_PALETTE, customPalettes: next } : { customPalettes: next });
    if (draft?.id === p.id) setDraft(null);
  };

  const light = isLightTheme();
  const mode = light ? "light" : "dark";
  const atLimit = list.length >= MAX_PALETTES && !list.some((p) => p.id === draft?.id);

  return (
    <div className="mt-1">
      {list.length > 0 ? (
        <div role="radiogroup" aria-label={t("appearance.customTitle")} className="grid grid-cols-3 gap-2">
          {list.map((p) => {
            const selected = a.palette === p.id;
            return (
              <div
                key={p.id}
                className={cn(
                  "group flex items-center gap-1 rounded-[var(--radius)] border p-1 text-left text-[0.84rem] transition-colors",
                  selected ? "border-accent bg-accent-soft text-fg" : "border-border text-muted hover:border-border-strong",
                )}
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => set({ palette: p.id, accent: p.colors[0] ?? a.accent })}
                  className="cf-press flex min-w-0 flex-1 items-center gap-2.5"
                >
                  <PaletteSwatch colors={customPalettePreview(p, mode)} />
                  <span className="truncate">{p.name}</span>
                </button>
                <div className="flex shrink-0 flex-col">
                  <button
                    type="button"
                    aria-label={`${t("appearance.customEdit")} ${p.name}`}
                    title={t("appearance.customEdit")}
                    onClick={() => startEdit(p)}
                    className="cf-press rounded p-1 text-faint hover:bg-hover hover:text-fg"
                  >
                    <Pencil className="size-3" />
                  </button>
                  <button
                    type="button"
                    aria-label={`${t("appearance.customDelete")} ${p.name}`}
                    title={t("appearance.customDelete")}
                    onClick={() => remove(p)}
                    className="cf-press rounded p-1 text-faint hover:bg-hover hover:text-danger"
                  >
                    <Trash2 className="size-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {!draft ? (
        <div className="mt-2 flex items-center gap-3">
          <Button variant="outline" size="sm" onClick={startNew} disabled={atLimit}>
            <Plus className="size-3.5" /> {t("appearance.customCreate")}
          </Button>
          {atLimit ? <span className="text-[0.78rem] text-faint">{t("appearance.customLimit")}</span> : null}
        </div>
      ) : (
        <div className="cf-enter mt-2 rounded-[var(--radius)] border border-border bg-surface-2 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[0.78rem] font-semibold tracking-wide text-fg uppercase">
              {list.some((p) => p.id === draft.id) ? t("appearance.customEdit") : t("appearance.customCreate")}
            </span>
            <button
              type="button"
              aria-label={t("appearance.customCloseEditor")}
              title={t("appearance.customCloseEditor")}
              onClick={() => setDraft(null)}
              className="cf-press rounded p-1 text-faint hover:bg-hover hover:text-fg"
            >
              <X className="size-3.5" />
            </button>
          </div>

          <div className="mt-2.5 flex flex-col gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="text-[0.78rem] text-muted">{t("appearance.customName")}</span>
              <Input
                value={draft.name}
                maxLength={48}
                placeholder={t("appearance.customNamePlaceholder")}
                onChange={(e) => setDraft((d) => (d ? { ...d, name: e.target.value } : d))}
                aria-label={t("appearance.customName")}
              />
            </label>

            <div className="flex flex-col gap-1">
              <span className="text-[0.78rem] text-muted">{t("appearance.customColors")}</span>
              <div className="flex flex-wrap items-center gap-2">
                {draft.colors.map((c, i) => (
                  <div key={i} className="flex items-center gap-1">
                    <label
                      className="cf-press relative size-9 cursor-pointer overflow-hidden rounded-full border-2 border-border-strong transition-transform hover:scale-105 focus-within:border-accent"
                      style={{ background: isHexColor(c) ? c : "transparent" }}
                      title={t(i === 0 ? "appearance.customColorPrimary" : i === 1 ? "appearance.customColorSecondary" : "appearance.customColorThird")}
                    >
                      <input
                        type="color"
                        value={isHexColor(c) ? c : "#000000"}
                        onChange={(e) => setColor(i, e.target.value)}
                        aria-label={t(i === 0 ? "appearance.customColorPrimary" : i === 1 ? "appearance.customColorSecondary" : "appearance.customColorThird")}
                        className="absolute inset-0 cursor-pointer opacity-0"
                      />
                    </label>
                    {draft.colors.length > 1 ? (
                      <button
                        type="button"
                        aria-label={t("appearance.customRemoveColor")}
                        title={t("appearance.customRemoveColor")}
                        onClick={() => removeColor(i)}
                        className="cf-press rounded p-0.5 text-faint hover:bg-hover hover:text-danger"
                      >
                        <X className="size-3" />
                      </button>
                    ) : null}
                  </div>
                ))}
                {draft.colors.length < 3 ? (
                  <button
                    type="button"
                    onClick={addColor}
                    aria-label={t("appearance.customAddColor")}
                    title={t("appearance.customAddColor")}
                    className="cf-press flex size-9 items-center justify-center rounded-full border border-dashed border-border-strong text-faint hover:border-accent hover:text-accent-text"
                  >
                    <Plus className="size-4" />
                  </button>
                ) : null}
              </div>
              <p className="text-[0.76rem] text-faint">{t("appearance.customColorsHint")}</p>
            </div>

            {/* Aperçu en direct de la palette (thème courant) */}
            <PalettePreview colors={draft.colors} mode={mode} label={t("appearance.customPreviewLive")} />

            <div className="flex items-center gap-2">
              <Button size="sm" onClick={save} disabled={!canSave}>
                <Check className="size-3.5" /> {t("common.save")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
                {t("common.cancel")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function PalettePreview({
  colors,
  mode,
  label,
}: {
  colors: string[];
  mode: "dark" | "light";
  label: string;
}) {
  const tk = deriveCustomPalette(colors, mode);
  return (
    <div>
      <div className="mb-1 text-[0.72rem] font-semibold tracking-wider text-faint uppercase">{label}</div>
      <div
        className="cf-enter overflow-hidden rounded-[var(--radius)] border p-2 transition-colors duration-200"
        style={{ background: tk.bg, borderColor: tk.border }}
      >
        <div className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full" style={{ background: "var(--accent)" }} />
          <span className="h-1.5 w-16 rounded-full" style={{ background: tk.faint }} />
          <span className="ml-auto h-3 w-10 rounded" style={{ background: tk.tone2 }} />
          <span className="h-3 w-6 rounded" style={{ background: tk.tone3 }} />
        </div>
        <div
          className="mt-2 rounded border p-2"
          style={{ background: tk.surface, borderColor: tk.border, color: tk.fg }}
        >
          <p className="text-[0.82rem]" style={{ color: tk.fg }}>
            Texte principal · <span style={{ color: tk.muted }}>secondaire</span> ·{" "}
            <span style={{ color: "var(--accent)" }}>lien</span>
          </p>
          <pre
            className="mt-1.5 rounded px-1.5 py-1 font-mono text-[0.74rem]"
            style={{ background: tk.codeBg, color: tk.muted }}
          >
            const palette = "{colors[0] ?? ""}";
          </pre>
        </div>
      </div>
    </div>
  );
}
