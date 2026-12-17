/**
 * Hubs de modèles (Hugging Face, ModelScope) : recherche, fichiers GGUF par
 * quantification, téléchargement direct avec taille, progression, pause,
 * reprise (HTTP Range) et import automatique dans le moteur local.
 */
import { useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  Download,
  Heart,
  Loader2,
  Pause,
  Play,
  Search,
  Square,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, on, toAppError } from "@/lib/api";
import type { GgufFile, HfRepo, HubDownloadView, HubSource } from "@/lib/contract";
import { keys } from "@/lib/queries";
import { cn, formatCount } from "@/lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { formatBytes } from "./HfModels";

const SOURCES: { id: HubSource; labelKey: string }[] = [
  { id: "huggingface", labelKey: "hubs.sourceHf" },
  { id: "modelscope", labelKey: "hubs.sourceModelScope" },
];

export function HubsPanel() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [source, setSource] = useState<HubSource>("huggingface");
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [repos, setRepos] = useState<HfRepo[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [files, setFiles] = useState<GgufFile[] | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloads, setDownloads] = useState<Record<string, HubDownloadView>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Téléchargements existants + progression temps réel.
  useEffect(() => {
    let alive = true;
    const offs: (() => void)[] = [];
    void api
      .hubDownloads()
      .then((list) => {
        if (!alive) return;
        setDownloads(Object.fromEntries(list.map((d) => [d.id, d])));
      })
      .catch(() => {});
    void on("hub:progress", (d) => {
      if (!alive) return;
      setDownloads((s) => ({ ...s, [d.id]: d }));
      if (d.status === "done") {
        void qc.invalidateQueries({ queryKey: keys.models });
        void qc.invalidateQueries({ queryKey: keys.providers });
      }
    }).then((off) => (alive ? offs.push(off) : off()));
    return () => {
      alive = false;
      for (const off of offs) off();
    };
  }, [qc]);

  const search = async () => {
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setError(null);
    setSelected(null);
    setFiles(null);
    try {
      setRepos(await api.hubSearch(source, q));
    } catch (e) {
      setError(toAppError(e).message);
      setRepos([]);
    } finally {
      setSearching(false);
    }
  };

  const openRepo = async (repo: string) => {
    setSelected(repo);
    setLoadingFiles(true);
    setError(null);
    setFiles(null);
    try {
      setFiles(await api.hubFiles(source, repo));
    } catch (e) {
      setError(toAppError(e).message);
      setFiles([]);
    } finally {
      setLoadingFiles(false);
    }
  };

  const startDownload = useCallback(
    async (file: GgufFile) => {
      if (!selected) return;
      setError(null);
      setNotice(null);
      try {
        const parts = file.parts && file.parts.length ? file.parts : [file.path];
        const label = file.quant ? `${file.quant} · ${selected.split("/")[1] ?? selected}` : file.path.split("/").pop() || file.path;
        const id = await api.hubDownload({
          source,
          repo: selected,
          files: parts,
          name: label,
          total: file.size || null,
        });
        setDownloads((s) =>
          s[id]
            ? s
            : {
                ...s,
                [id]: {
                  id,
                  source,
                  repo: selected,
                  name: label,
                  files: parts.length,
                  total: file.size || null,
                  received: 0,
                  status: "downloading",
                  error: null,
                  localId: null,
                },
              },
        );
      } catch (e) {
        setError(toAppError(e).message);
      }
    },
    [selected, source],
  );

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(toAppError(e).message);
    }
  };

  const load = async (localId: string, id: string) => {
    setBusy(`load:${id}`);
    setNotice(null);
    setError(null);
    try {
      await api.localLoadModel(localId);
      setNotice(t("hubs.loadDone"));
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(null);
    }
  };

  const list = Object.values(downloads).sort((a, b) => a.name.localeCompare(b.name));
  const sourceLabel = (s: HubSource) => t(`hubs.${s === "modelscope" ? "sourceModelScope" : "sourceHf"}`);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-[0.95rem] font-semibold">
            <Download className="size-4 text-accent-text" /> {t("hubs.title")}
          </h3>
          <p className="mt-1 max-w-[65ch] text-[0.82rem] leading-relaxed text-muted">{t("hubs.intro")}</p>
        </div>
        <div role="tablist" aria-label={t("hubs.source")} className="flex rounded-[var(--radius)] border border-border bg-bg p-0.5">
          {SOURCES.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={source === s.id}
              onClick={() => {
                setSource(s.id);
                setRepos(null);
                setSelected(null);
                setFiles(null);
                setError(null);
              }}
              className={cn(
                "cf-press rounded px-2.5 py-1 text-[0.8rem] transition-colors",
                source === s.id ? "bg-surface-2 text-fg shadow-sm" : "text-muted hover:text-fg",
              )}
            >
              {t(s.labelKey)}
            </button>
          ))}
        </div>
      </div>

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <Input
          aria-label={t("hubs.search", { source: sourceLabel(source) })}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("hubs.searchPlaceholder")}
          spellCheck={false}
          className="font-mono"
        />
        <Button variant="accent" type="submit" disabled={searching || !query.trim()}>
          {searching ? <Loader2 className="animate-spin" /> : <Search />} {t("hubs.searchButton")}
        </Button>
      </form>

      {error ? (
        <p role="alert" className="rounded-[var(--radius)] border border-danger/40 bg-danger/10 px-3 py-2 text-[0.82rem] text-danger">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="rounded-[var(--radius)] border border-border bg-bg/50 px-3 py-2 text-[0.82rem] text-muted">{notice}</p>
      ) : null}

      {repos ? (
        repos.length === 0 ? (
          <p className="text-[0.84rem] text-muted">{t("hubs.noResults")}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-[var(--radius)] border border-border">
            {repos.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => void openRepo(r.id)}
                  aria-expanded={selected === r.id}
                  className={cn(
                    "flex w-full items-center gap-3 px-3 py-2 text-left text-[0.86rem] transition-colors hover:bg-hover",
                    selected === r.id && "bg-surface-2",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate font-mono">{r.id}</span>
                  {r.downloads ? (
                    <span className="flex shrink-0 items-center gap-1 text-[0.74rem] text-faint tabular-nums">
                      <Download className="size-3" /> {formatCount(r.downloads, i18n.language)}
                    </span>
                  ) : null}
                  {r.likes ? (
                    <span className="flex shrink-0 items-center gap-1 text-[0.74rem] text-faint tabular-nums">
                      <Heart className="size-3" /> {formatCount(r.likes, i18n.language)}
                    </span>
                  ) : null}
                </button>
                {selected === r.id ? (
                  <div className="border-t border-border bg-bg/40 px-3 py-2">
                    {loadingFiles ? (
                      <p className="flex items-center gap-2 text-[0.82rem] text-muted">
                        <Loader2 className="size-3.5 animate-spin" /> {t("common.loading")}
                      </p>
                    ) : files && files.length === 0 ? (
                      <p className="text-[0.82rem] text-muted">{t("hubs.noFiles")}</p>
                    ) : files ? (
                      <ul className="flex flex-col gap-1">
                        {files.map((f) => (
                          <li
                            key={f.path}
                            className="flex items-center gap-3 rounded-[var(--radius)] border border-border bg-surface px-2.5 py-1.5 text-[0.82rem]"
                          >
                            {f.quant ? (
                              <span className="rounded bg-accent-soft px-1.5 py-px font-mono text-[0.72rem] text-accent-text">
                                {f.quant}
                              </span>
                            ) : null}
                            <span className="min-w-0 flex-1 truncate font-mono text-muted" title={f.path}>
                              {f.path}
                            </span>
                            {(f.parts?.length ?? 1) > 1 ? (
                              <span className="shrink-0 text-[0.72rem] text-faint">
                                {t("hubs.parts", { count: f.parts?.length ?? 1 })}
                              </span>
                            ) : null}
                            <span className="shrink-0 text-faint tabular-nums">{formatBytes(f.size)}</span>
                            <Button size="sm" variant="ghost" onClick={() => void startDownload(f)}>
                              <Download /> {t("hubs.download")}
                            </Button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )
      ) : null}

      {list.length ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-[0.72rem] font-semibold tracking-wider text-faint uppercase">{t("hubs.downloads")}</h3>
          <ul className="flex flex-col gap-2">
            {list.map((d) => {
              const pct =
                d.total && d.total > 0
                  ? Math.min(100, Math.round((d.received / d.total) * 100))
                  : d.status === "done"
                    ? 100
                    : 0;
              return (
                <li key={d.id} className="rounded-[var(--radius)] border border-border bg-surface px-3 py-2 text-[0.8rem]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-medium">{d.name}</span>
                    <span className="shrink-0 rounded border border-border px-1.5 py-px text-[0.68rem] text-faint">
                      {sourceLabel(d.source)}
                    </span>
                    <span
                      className={cn(
                        "shrink-0 text-[0.74rem]",
                        d.status === "done"
                          ? "text-ok"
                          : d.status === "error" || d.status === "cancelled"
                            ? "text-danger"
                            : d.status === "paused"
                              ? "text-warn"
                              : "text-accent-text",
                      )}
                    >
                      {t(`hubs.status.${d.status}`)}
                    </span>
                    {d.status === "downloading" ? (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={t("hubs.pause")}
                        title={t("hubs.pause")}
                        onClick={() => void act(() => api.hubDownloadPause(d.id))}
                      >
                        <Pause />
                      </Button>
                    ) : null}
                    {d.status === "paused" || d.status === "error" ? (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={t("hubs.resume")}
                        title={t("hubs.resume")}
                        onClick={() => void act(() => api.hubDownloadResume(d.id))}
                      >
                        <Play />
                      </Button>
                    ) : null}
                    {d.status === "downloading" || d.status === "paused" ? (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={t("hubs.cancel")}
                        title={t("hubs.cancel")}
                        onClick={() => void act(() => api.hubDownloadCancel(d.id))}
                      >
                        <Square />
                      </Button>
                    ) : (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={t("common.delete")}
                        title={t("common.delete")}
                        onClick={() =>
                          void act(async () => {
                            await api.hubDownloadRemove(d.id);
                            setDownloads((s) => {
                              const next = { ...s };
                              delete next[d.id];
                              return next;
                            });
                          })
                        }
                      >
                        <Trash2 />
                      </Button>
                    )}
                  </div>
                  {d.status === "downloading" || d.status === "paused" ? (
                    <>
                      <div
                        role="progressbar"
                        aria-label={d.name}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={pct}
                        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-border"
                      >
                        <div
                          className={cn(
                            "cf-grow h-full rounded-full transition-[width]",
                            d.status === "paused" ? "bg-warn" : "bg-accent",
                          )}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <p className="mt-1 flex justify-between text-[0.74rem] text-faint tabular-nums">
                        <span className="truncate">
                          {d.files > 1 ? t("hubs.parts", { count: d.files }) : d.repo}
                        </span>
                        <span>
                          {d.total
                            ? `${formatBytes(d.received)} / ${formatBytes(d.total)} · ${pct} %`
                            : formatBytes(d.received)}
                        </span>
                      </p>
                    </>
                  ) : null}
                  {d.status === "error" ? <p className="mt-1 text-danger">{d.error ?? t("hubs.failed")}</p> : null}
                  {d.status === "done" ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[0.76rem] text-muted">
                      <span className="flex items-center gap-1 text-ok">
                        <CheckCircle2 className="size-3.5" /> {t("hubs.imported")}
                      </span>
                      {d.localId ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy !== null}
                          onClick={() => void load(d.localId!, d.id)}
                        >
                          {busy === `load:${d.id}` ? <Loader2 className="animate-spin" /> : <Play />}
                          {busy === `load:${d.id}` ? t("hubs.loading") : t("hubs.load")}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
