/**
 * Modèles Hugging Face (GGUF) : recherche dans le Hub, liste des quantizations
 * d'un dépôt et téléchargement via la source Ollama active (qui réutilise ses
 * blobs sans les dupliquer).
 */
import { useQueryClient } from "@tanstack/react-query";
import { Download, Heart, Loader2, Search, Square, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, on, toAppError } from "@/lib/api";
import type { GgufFile, HfRepo, PullProgress } from "@/lib/contract";
import { keys, useProviders } from "@/lib/queries";
import { cn, formatCount } from "@/lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "—";
  const units = ["o", "Ko", "Mo", "Go", "To"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

interface ActivePull {
  name: string;
  status: string;
  total: number | null;
  completed: number | null;
  error: string | null;
  done: boolean;
}

export function HfModels() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { data: providers = [] } = useProviders();
  const hasOllama = providers.some((p) => p.config.kind === "ollama" && p.config.enabled);

  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [repos, setRepos] = useState<HfRepo[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [files, setFiles] = useState<GgufFile[] | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pulls, setPulls] = useState<Record<string, ActivePull>>({});
  const [pullByModel, setPullByModel] = useState<Record<string, string>>({});

  // Progression et fin des téléchargements (événements du backend).
  useEffect(() => {
    let alive = true;
    const offs: (() => void)[] = [];
    void on("pull:progress", (p: PullProgress) => {
      if (!alive) return;
      setPulls((s) => {
        const prev = s[p.pullId];
        if (!prev) return s;
        return {
          ...s,
          [p.pullId]: { ...prev, status: p.status, total: p.total ?? null, completed: p.completed ?? null },
        };
      });
    }).then((off) => (alive ? offs.push(off) : off()));
    void on("pull:done", (d) => {
      if (!alive) return;
      setPulls((s) => {
        const prev = s[d.pullId];
        if (!prev) return s;
        return {
          ...s,
          [d.pullId]: {
            ...prev,
            done: true,
            status: d.error ? prev.status : "success",
            error: d.error ? d.error.message : null,
            completed: d.error ? prev.completed : (prev.total ?? prev.completed),
          },
        };
      });
      setPullByModel((s) => {
        const next = { ...s };
        for (const k of Object.keys(next)) if (next[k] === d.pullId) delete next[k];
        return next;
      });
      if (!d.error) {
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
      const list = await api.hfSearch(q);
      setRepos(list);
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
      setFiles(await api.hfFiles(repo));
    } catch (e) {
      setError(toAppError(e).message);
      setFiles([]);
    } finally {
      setLoadingFiles(false);
    }
  };

  const download = useCallback(
    async (file: GgufFile) => {
      setError(null);
      try {
        const id = await api.pullModel(file.ollamaName, null);
        setPulls((s) => ({
          ...s,
          [id]: {
            name: file.ollamaName,
            status: t("hf.starting"),
            total: file.size || null,
            completed: 0,
            error: null,
            done: false,
          },
        }));
        setPullByModel((s) => ({ ...s, [file.ollamaName]: id }));
      } catch (e) {
        setError(toAppError(e).message);
      }
    },
    [t],
  );

  const cancel = async (pullId: string) => {
    try {
      await api.cancelPull(pullId);
    } catch (e) {
      setError(toAppError(e).message);
    }
  };

  const dismiss = (pullId: string) =>
    setPulls((s) => {
      const next = { ...s };
      delete next[pullId];
      return next;
    });

  const activeIds = Object.entries(pulls)
    .filter(([, p]) => !p.done)
    .map(([id]) => id);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-[0.84rem] text-muted">{t("hf.intro")}</p>
      {!hasOllama ? (
        <p className="rounded-[var(--radius)] border border-warn/40 bg-warn/10 px-3 py-2 text-[0.8rem] text-warn">
          {t("hf.needsOllama")}
        </p>
      ) : null}

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <Input
          aria-label={t("hf.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("hf.searchPlaceholder")}
          spellCheck={false}
          className="font-mono"
        />
        <Button variant="accent" type="submit" disabled={searching || !query.trim()}>
          {searching ? <Loader2 className="animate-spin" /> : <Search />} {t("hf.searchButton")}
        </Button>
      </form>

      {error ? <p className="text-[0.82rem] text-danger">{error}</p> : null}

      {repos ? (
        repos.length === 0 ? (
          <p className="text-[0.84rem] text-muted">{t("hf.noResults")}</p>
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
                      <p className="text-[0.82rem] text-muted">{t("hf.noFiles")}</p>
                    ) : files ? (
                      <ul className="flex flex-col gap-1">
                        {files.map((f) => {
                          const pullId = pullByModel[f.ollamaName];
                          const busy = pullId !== undefined && activeIds.includes(pullId);
                          return (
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
                              <span className="shrink-0 text-faint tabular-nums">{formatBytes(f.size)}</span>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busy || f.ollamaName in pullByModel}
                                onClick={() => void download(f)}
                              >
                                {busy ? <Loader2 className="animate-spin" /> : <Download />}{" "}
                                {busy ? t("hf.downloading") : t("hf.download")}
                              </Button>
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )
      ) : null}

      {Object.keys(pulls).length ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-[0.72rem] font-semibold tracking-wider text-faint uppercase">{t("hf.downloads")}</h3>
          <ul className="flex flex-col gap-2">
            {Object.entries(pulls).map(([id, p]) => {
              const pct = p.total && p.completed ? Math.min(100, Math.round((p.completed / p.total) * 100)) : 0;
              return (
                <li
                  key={id}
                  className="rounded-[var(--radius)] border border-border bg-surface px-3 py-2 text-[0.8rem]"
                >
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-mono">{p.name}</span>
                    {p.done ? (
                      <Button size="icon-sm" variant="ghost" onClick={() => dismiss(id)} aria-label={t("common.delete")}>
                        <Trash2 />
                      </Button>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => void cancel(id)}>
                        <Square /> {t("common.cancel")}
                      </Button>
                    )}
                  </div>
                  {p.done ? (
                    <p className={p.error ? "mt-1 text-danger" : "mt-1 text-ok"}>
                      {p.error ?? t("hf.done")}
                    </p>
                  ) : (
                    <>
                      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-border">
                        <div
                          className="h-full rounded-full bg-accent transition-[width] duration-300 ease-out"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <p className="mt-1 flex justify-between text-[0.74rem] text-faint tabular-nums">
                        <span className="truncate">{p.status}</span>
                        <span>
                          {p.total ? `${formatBytes(p.completed ?? 0)} / ${formatBytes(p.total)} · ${pct} %` : ""}
                        </span>
                      </p>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
