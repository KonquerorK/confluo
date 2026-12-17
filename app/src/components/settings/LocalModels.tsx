/**
 * Modèles locaux (GGUF déjà présents sur le disque) : import sans
 * retéléchargement, fiche (nom, format, taille, compatibilité), chargement via
 * llama-server piloté par Confluo. Les modèles importés deviennent le provider
 * `local` (identifiants `local/<id>`) dans le sélecteur de modèles.
 */
import { useQueryClient } from "@tanstack/react-query";
import {
  Cpu,
  FileSearch,
  FolderOpen,
  FolderSearch,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, on, toAppError } from "@/lib/api";
import type { EngineProgress, LocalModel } from "@/lib/contract";
import { keys } from "@/lib/queries";
import { pickFile, pickFolder } from "@/lib/picker";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { formatBytes } from "./HfModels";

function ctxLabel(n: number | null): string {
  if (!n) return "—";
  return n >= 1024 ? `${Math.round(n / 1024)} K` : String(n);
}

export function LocalModels() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [models, setModels] = useState<LocalModel[] | null>(null);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<Record<string, EngineProgress>>({});

  const refresh = useCallback(async () => {
    try {
      setModels(await api.localListModels());
    } catch (e) {
      setError(toAppError(e).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    let alive = true;
    void on("engine:progress", (p: EngineProgress) => {
      if (!alive) return;
      const key = `${p.kind}:${p.name}`;
      setProgress((s) => {
        if (p.done && !p.error) {
          const next = { ...s };
          delete next[key];
          return next;
        }
        return { ...s, [key]: p };
      });
    });
    return () => {
      alive = false;
    };
  }, []);

  const afterChange = (list: LocalModel[]) => {
    setModels(list);
    void qc.invalidateQueries({ queryKey: keys.models });
    void qc.invalidateQueries({ queryKey: keys.providers });
  };

  const run = async (tag: string, fn: () => Promise<LocalModel[]>, success?: (list: LocalModel[]) => string) => {
    setBusy(tag);
    setError(null);
    setNotice(null);
    try {
      const list = await fn();
      afterChange(list);
      if (success) setNotice(success(list));
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(null);
    }
  };

  const scan = () =>
    void run("scan", () => api.localScanModels(), (list) =>
      list.length === 0 ? t("local.scanEmpty") : t("local.scanDone", { count: list.length }),
    );

  const importFrom = (target: string) =>
    void run("import", () => api.localImportModel(target), (list) => {
      setPath("");
      return t("local.importDone", { count: list.length });
    });

  const doImport = () => {
    const target = path.trim();
    if (target) importFrom(target);
  };

  const browseFile = async () => {
    const file = await pickFile({
      title: t("local.pickFile"),
      filters: [{ name: "GGUF", extensions: ["gguf"] }],
    });
    if (file) {
      setPath(file);
      importFrom(file);
    }
  };

  const browseFolder = async () => {
    const dir = await pickFolder(t("local.pickFolder"));
    if (dir) {
      setPath(dir);
      importFrom(dir);
    }
  };

  const load = (m: LocalModel) =>
    void run(`load:${m.id}`, () => api.localLoadModel(m.id), () => t("local.loadDone", { name: m.name }));

  const remove = (m: LocalModel) =>
    void run(`remove:${m.id}`, () => api.localRemoveModel(m.id), () => t("local.removed", { name: m.name }));

  const activeProgress = Object.values(progress);

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-[0.95rem] font-semibold">
            <HardDrive className="size-4 text-accent-text" /> {t("local.title")}
          </h3>
          <p className="mt-1 max-w-[65ch] text-[0.82rem] leading-relaxed text-muted">{t("local.intro")}</p>
        </div>
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={scan}>
          {busy === "scan" ? <Loader2 className="animate-spin" /> : <RefreshCw />} {t("local.scan")}
        </Button>
      </div>

      <div className="flex gap-2">
        <Input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && path.trim() && busy === null) doImport();
          }}
          placeholder={t("local.pathPlaceholder")}
          aria-label={t("local.pathPlaceholder")}
        />
        <Button disabled={busy !== null || !path.trim()} onClick={doImport}>
          {busy === "import" ? <Loader2 className="animate-spin" /> : <FolderOpen />} {t("local.import")}
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void browseFile()}>
          <FileSearch /> {t("local.browseFile")}
        </Button>
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void browseFolder()}>
          <FolderSearch /> {t("local.browseFolder")}
        </Button>
      </div>

      {error ? (
        <p role="alert" className="rounded-[var(--radius)] border border-danger/40 bg-danger/10 px-3 py-2 text-[0.82rem] text-danger">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="rounded-[var(--radius)] border border-border bg-bg/50 px-3 py-2 text-[0.82rem] text-muted">{notice}</p>
      ) : null}

      {activeProgress.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {activeProgress.map((p) => {
            const key = `${p.kind}:${p.name}`;
            const pct = p.total && p.total > 0 ? Math.min(100, Math.round((p.received / p.total) * 100)) : null;
            return (
              <li
                key={key}
                className="rounded-[var(--radius)] border border-border bg-surface px-3 py-2 text-[0.8rem]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <Loader2 className="size-3.5 shrink-0 animate-spin text-accent-text" />
                    <span className="truncate">
                      {p.error ? t("local.engineError") : t("local.engineDownload", { name: p.name })}
                    </span>
                  </span>
                  <span className="shrink-0 text-faint tabular-nums">
                    {p.total ? `${formatBytes(p.received)} / ${formatBytes(p.total)} · ${pct} %` : formatBytes(p.received)}
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-border">
                  <div
                    className="h-full rounded-full bg-accent transition-all"
                    style={{ width: pct !== null ? `${pct}%` : "35%" }}
                  />
                </div>
                {p.error ? <p className="mt-1 text-danger">{p.error}</p> : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {models === null ? (
        <p className="flex items-center gap-2 text-[0.82rem] text-muted">
          <Loader2 className="size-3.5 animate-spin" /> {t("common.loading")}
        </p>
      ) : models.length === 0 ? (
        <p className="rounded-[var(--radius)] border border-dashed border-border px-3 py-4 text-[0.82rem] text-muted">
          {t("local.empty")}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {models.map((m) => {
            const loading = busy === `load:${m.id}`;
            const removing = busy === `remove:${m.id}`;
            const compatTone =
              m.compatible === "ok"
                ? "text-ok"
                : m.compatible === "warn"
                  ? "text-warn"
                  : "text-danger";
            return (
              <li key={m.id} className="rounded-[var(--radius)] border border-border bg-surface px-3 py-2.5">
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-[0.88rem] font-medium">{m.name}</span>
                      {m.loaded ? (
                        <span className="flex items-center gap-1 rounded-full bg-ok/15 px-2 py-px text-[0.7rem] text-ok">
                          <span className="size-1.5 rounded-full bg-ok" /> {t("local.loaded")}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[0.72rem] text-faint" title={m.path}>
                      {m.path}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[0.72rem]">
                      <span className="rounded bg-accent-soft px-1.5 py-px font-mono text-accent-text">{m.format}</span>
                      {m.quantization ? (
                        <span className="rounded border border-border px-1.5 py-px font-mono text-muted">
                          {m.quantization}
                        </span>
                      ) : null}
                      {m.architecture ? (
                        <span className="rounded border border-border px-1.5 py-px font-mono text-muted">
                          {m.architecture}
                        </span>
                      ) : null}
                      <span className="text-faint">
                        <Cpu className="mr-1 inline size-3" />
                        {t("local.context", { ctx: ctxLabel(m.contextLength) })}
                      </span>
                      <span className="text-muted tabular-nums">{formatBytes(m.sizeBytes)}</span>
                      <span className={cn("font-medium", compatTone)}>
                        {t(`local.compat.${m.compatible}`)}
                      </span>
                      {!m.chatTemplate ? (
                        <span className="text-warn">{t("local.noTemplate")}</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button size="sm" disabled={busy !== null} onClick={() => load(m)}>
                      {loading ? <Loader2 className="animate-spin" /> : <Play />}{" "}
                      {loading ? t("local.loading") : m.loaded ? t("local.reload") : t("local.load")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t("local.remove")}
                      title={t("local.remove")}
                      disabled={busy !== null}
                      onClick={() => remove(m)}
                    >
                      {removing ? <Loader2 className="animate-spin" /> : <Trash2 />}
                    </Button>
                  </div>
                </div>
                <p className="mt-1.5 text-[0.74rem] text-muted">
                  {t(`local.compatHint.${m.compatible}`)}
                </p>
              </li>
            );
          })}
        </ul>
      )}

      <p className="text-[0.74rem] leading-relaxed text-faint">{t("local.footnote")}</p>
    </section>
  );
}
