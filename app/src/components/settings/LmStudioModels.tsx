/**
 * LM Studio : détecte les fichiers GGUF déjà présents dans les dossiers de
 * modèles de LM Studio et permet de les importer dans le moteur local.
 */
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, FileBox, FolderOpen, Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, toAppError } from "@/lib/api";
import type { LocalGguf } from "@/lib/contract";
import { keys } from "@/lib/queries";
import { pickFolder } from "@/lib/picker";
import { Button } from "../ui/button";
import { formatBytes } from "./HfModels";

export function LmStudioModels() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [files, setFiles] = useState<LocalGguf[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const scan = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setFiles(await api.lmstudioScan());
    } catch (e) {
      setError(toAppError(e).message);
      setFiles([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void scan();
  }, [scan]);

  const importFile = async (f: LocalGguf) => {
    setBusy(f.path);
    setError(null);
    setNotice(null);
    try {
      const count = await api.localImportModel(f.path);
      setNotice(t("lmstudio.imported", { count }));
      void qc.invalidateQueries({ queryKey: keys.localModels });
      void qc.invalidateQueries({ queryKey: keys.models });
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(null);
    }
  };

  const pickDir = async () => {
    const dir = await pickFolder(t("lmstudio.pickFolder"));
    if (!dir) return;
    setBusy(dir);
    setError(null);
    setNotice(null);
    try {
      const count = await api.localImportModel(dir);
      setNotice(t("lmstudio.imported", { count }));
      void qc.invalidateQueries({ queryKey: keys.localModels });
      void qc.invalidateQueries({ queryKey: keys.models });
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-[0.95rem] font-semibold">
            <FolderOpen className="size-4 text-accent-text" /> {t("lmstudio.title")}
          </h3>
          <p className="mt-1 max-w-[65ch] text-[0.82rem] leading-relaxed text-muted">{t("lmstudio.intro")}</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void pickDir()}>
            <FolderOpen /> {t("lmstudio.chooseFolder")}
          </Button>
          <Button size="sm" variant="outline" onClick={() => void scan()} disabled={loading}>
            {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />} {t("ollamaModels.refresh")}
          </Button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="rounded-[var(--radius)] border border-danger/40 bg-danger/10 px-3 py-2 text-[0.82rem] text-danger">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="flex items-center gap-1.5 rounded-[var(--radius)] border border-border bg-bg/50 px-3 py-2 text-[0.82rem] text-ok">
          <CheckCircle2 className="size-3.5" /> {notice}
        </p>
      ) : null}

      {files === null ? (
        <p className="flex items-center gap-2 text-[0.82rem] text-muted">
          <Loader2 className="size-3.5 animate-spin" /> {t("common.loading")}
        </p>
      ) : files.length === 0 ? (
        <p className="text-[0.82rem] text-muted">{t("lmstudio.none")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-[var(--radius)] border border-border">
          {files.map((f) => (
            <li key={f.path} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[0.82rem]">
              <FileBox className="size-3.5 shrink-0 text-faint" />
              <span className="min-w-0 flex-1 truncate" title={f.path}>
                {f.name}
              </span>
              <span className="shrink-0 text-[0.74rem] text-faint tabular-nums">{formatBytes(f.size)}</span>
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void importFile(f)}>
                {busy === f.path ? <Loader2 className="animate-spin" /> : null}
                {busy === f.path ? t("lmstudio.importing") : t("local.import")}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
