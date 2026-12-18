/**
 * Volet Fichiers du mode Code : parcours des dossiers du projet et aperçu
 * texte en lecture seule (numéroté, 200 Ko max, binaires refusés avec un
 * message clair). Les chemins restent confinés au dossier de travail.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, File, FileText, Folder, FolderOpen, Loader2, RefreshCw, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";

export function CodeFilesPanel({ workspace }: { workspace: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const ws = workspace.trim();
  const [dir, setDir] = useState("");
  const [file, setFile] = useState<string | null>(null);

  const ls = useQuery({
    queryKey: ["code-files", ws, dir],
    queryFn: () => api.codeListDir(ws, dir),
    enabled: ws.length > 0 && file === null,
    retry: false,
  });
  const content = useQuery({
    queryKey: ["code-file", ws, file],
    queryFn: () => api.codeReadFile(ws, file ?? ""),
    enabled: ws.length > 0 && file !== null,
    retry: false,
  });

  if (!ws) {
    return <p className="text-[0.76rem] text-faint">{t("code.files.noWorkspace")}</p>;
  }

  const up = () => {
    const parts = dir.split("/").filter(Boolean);
    parts.pop();
    setDir(parts.join("/"));
  };

  if (file !== null) {
    return (
      <div className="flex flex-col gap-2" data-code-file>
        <div className="flex items-center gap-1.5">
          <Button size="icon-sm" variant="ghost" aria-label={t("code.files.closeFile")} onClick={() => setFile(null)}>
            <X />
          </Button>
          <FileText className="size-3.5 shrink-0 text-faint" />
          <span className="min-w-0 flex-1 truncate font-mono text-[0.74rem]" title={file}>
            {file}
          </span>
        </div>
        {content.isLoading ? (
          <p className="flex items-center gap-1.5 text-[0.74rem] text-faint">
            <Loader2 className="size-3.5 animate-spin" /> {t("common.loading")}
          </p>
        ) : content.isError ? (
          <p role="alert" className="rounded border border-danger/40 bg-danger/10 px-2 py-1.5 text-[0.74rem] text-danger">
            {content.error instanceof Error ? content.error.message : t("code.files.readError")}
          </p>
        ) : (
          <pre className="max-h-[60vh] overflow-auto rounded-[var(--radius)] border border-border bg-bg/60 px-2 py-1.5 font-mono text-[0.7rem] leading-relaxed whitespace-pre text-fg">
            {content.data}
          </pre>
        )}
      </div>
    );
  }

  const entries = ls.data ?? [];
  return (
    <div className="flex flex-col gap-2" data-code-files>
      <div className="flex items-center gap-1.5">
        <Button size="icon-sm" variant="ghost" aria-label={t("code.files.up")} disabled={!dir} onClick={up}>
          <ArrowUp />
        </Button>
        <span className="min-w-0 flex-1 truncate font-mono text-[0.74rem] text-muted" title={`/${dir}`}>
          /{dir}
        </span>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t("code.files.refresh")}
          onClick={() => void qc.invalidateQueries({ queryKey: ["code-files", ws, dir] })}
        >
          <RefreshCw />
        </Button>
      </div>
      {ls.isLoading ? (
        <p className="flex items-center gap-1.5 text-[0.74rem] text-faint">
          <Loader2 className="size-3.5 animate-spin" /> {t("common.loading")}
        </p>
      ) : ls.isError ? (
        <p role="alert" className="rounded border border-danger/40 bg-danger/10 px-2 py-1.5 text-[0.74rem] text-danger">
          {ls.error instanceof Error ? ls.error.message : t("code.files.readError")}
        </p>
      ) : entries.length === 0 ? (
        <p className="text-[0.74rem] text-faint">{t("code.files.empty")}</p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {entries.map((e) => (
            <li key={e.path}>
              <button
                type="button"
                onClick={() => {
                  if (e.isDir) setDir(e.path);
                  else setFile(e.path);
                }}
                className={cn(
                  "cf-press flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-[0.78rem] transition-colors",
                  "hover:bg-hover",
                )}
              >
                {e.isDir ? (
                  <Folder className="size-3.5 shrink-0 text-accent-text" />
                ) : (
                  <File className="size-3.5 shrink-0 text-faint" />
                )}
                <span className="min-w-0 flex-1 truncate font-mono text-[0.74rem]" title={e.path}>
                  {e.name}
                </span>
                {!e.isDir && e.size > 0 ? (
                  <span className="shrink-0 text-[0.66rem] text-faint tabular-nums">
                    {e.size < 1024 ? `${e.size} o` : `${Math.round(e.size / 1024)} Ko`}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="flex items-center gap-1 text-[0.68rem] text-faint">
        <FolderOpen className="size-3" /> {t("code.files.hint")}
      </p>
    </div>
  );
}
