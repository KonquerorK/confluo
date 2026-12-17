import { Download, Loader2, Plus, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, toAppError } from "@/lib/api";
import type { ManualModel } from "@/lib/contract";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

/** Catalogue importable selon l'URL du provider (aucun = pas de bouton). */
export function catalogFor(baseUrl: string | null | undefined): string | null {
  return baseUrl && /(^|\.|\/\/)freepi\.ai(\/|$|:)/i.test(baseUrl) ? "free-pi" : null;
}

/** Fusionne sans doublon ; les entrées importées mettent à jour le nom affiché. */
export function mergeModels(current: ManualModel[], incoming: ManualModel[]): ManualModel[] {
  const out = [...current];
  for (const m of incoming) {
    const i = out.findIndex((x) => x.id === m.id);
    if (i === -1) out.push(m);
    else if (m.displayName) out[i] = { id: m.id, displayName: m.displayName };
  }
  return out;
}

export function ManualModels({
  models,
  baseUrl,
  onChange,
}: {
  models: ManualModel[];
  baseUrl: string | null | undefined;
  onChange: (m: ManualModel[]) => void;
}) {
  const { t } = useTranslation();
  const [id, setId] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const catalog = catalogFor(baseUrl);

  const add = () => {
    const ids = id
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!ids.length) return;
    onChange(mergeModels(models, ids.map((x) => ({ id: x }))));
    setId("");
  };

  const importCatalog = async () => {
    if (!catalog) return;
    setBusy(true);
    setNote(null);
    try {
      const list = await api.importCatalog(catalog);
      onChange(mergeModels(models, list));
      setNote({ ok: true, text: t("providers.imported", { count: list.length }) });
    } catch (e) {
      setNote({ ok: false, text: toAppError(e).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <Input
          aria-label={t("providers.modelId")}
          value={id}
          onChange={(e) => setId(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          placeholder={t("providers.modelIdPlaceholder")}
          className="font-mono"
          spellCheck={false}
        />
        <Button variant="ghost" onClick={add} disabled={!id.trim()} title={t("providers.addModel")}>
          <Plus /> {t("providers.addModel")}
        </Button>
        {catalog ? (
          <Button variant="ghost" onClick={() => void importCatalog()} disabled={busy} title={t("providers.importCatalog")}>
            {busy ? <Loader2 className="animate-spin" /> : <Download />} {t("providers.importCatalog")}
          </Button>
        ) : null}
      </div>
      {note ? <p className={note.ok ? "text-[0.78rem] text-ok" : "text-[0.78rem] text-danger"}>{note.text}</p> : null}
      {models.length ? (
        <ul className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto" aria-label={t("providers.models")}>
          {models.map((m) => (
            <li
              key={m.id}
              className="flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-[0.76rem]"
              title={m.displayName ?? m.id}
            >
              <span className="font-mono">{m.id}</span>
              <button
                type="button"
                className="rounded-full p-0.5 text-muted hover:bg-hover hover:text-fg"
                onClick={() => onChange(models.filter((x) => x.id !== m.id))}
                aria-label={t("providers.removeModel", { id: m.id })}
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
          <li>
            <button type="button" className="px-1 text-[0.76rem] text-muted hover:text-fg" onClick={() => onChange([])}>
              {t("providers.clearModels")}
            </button>
          </li>
        </ul>
      ) : null}
    </div>
  );
}
