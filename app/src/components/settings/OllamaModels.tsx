/**
 * Modèles Ollama : liste des modèles déjà installés (taille, famille,
 * quantification) et téléchargement par nom avec progression, pause / reprise
 * (Ollama reprend les blobs partiels) et annulation.
 */
import { useQueryClient } from "@tanstack/react-query";
import { Boxes, Download, Loader2, Pause, Play, RefreshCw, Square } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, on, toAppError } from "@/lib/api";
import type { OllamaModel } from "@/lib/contract";
import { keys } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { formatBytes } from "./HfModels";

interface PullRow {
  id: string;
  name: string;
  status: string;
  total: number | null;
  completed: number;
  state: "downloading" | "paused" | "done" | "error";
  error: string | null;
}

export function OllamaModels() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [models, setModels] = useState<OllamaModel[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [name, setName] = useState("");
  const [pulls, setPulls] = useState<PullRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setModels(await api.ollamaInstalled());
    } catch (e) {
      setError(toAppError(e).message);
      setModels([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Progression des pulls Ollama (évènements `pull:progress` / `pull:done`).
  useEffect(() => {
    let alive = true;
    const offs: (() => void)[] = [];
    void on("pull:progress", (p) => {
      if (!alive) return;
      setPulls((rows) =>
        rows.map((r) =>
          r.id === p.pullId && r.state === "downloading"
            ? {
                ...r,
                status: p.status,
                total: p.total ?? r.total,
                completed: p.completed ?? r.completed,
              }
            : r,
        ),
      );
    }).then((off) => (alive ? offs.push(off) : off()));
    void on("pull:done", (d) => {
      if (!alive) return;
      setPulls((rows) =>
        rows.map((r) => {
          if (r.id !== d.pullId) return r;
          // Une pause volontaire annule le pull côté Ollama : on garde l'état en pause.
          if (r.state === "paused") return r;
          if (d.error && d.error.code !== "cancelled") {
            return { ...r, state: "error", error: d.error.message };
          }
          if (d.error) return { ...r, state: "error", error: d.error.message };
          return { ...r, state: "done", status: "success", completed: r.total ?? r.completed };
        }),
      );
      if (!d.error) {
        void refresh();
        void qc.invalidateQueries({ queryKey: keys.models });
      }
    }).then((off) => (alive ? offs.push(off) : off()));
    return () => {
      alive = false;
      for (const off of offs) off();
    };
  }, [qc, refresh]);

  const start = async (modelName?: string) => {
    const target = (modelName ?? name).trim();
    if (!target) return;
    setError(null);
    try {
      const id = await api.pullModel(target);
      setPulls((rows) => [
        ...rows.filter((r) => !(r.name === target && (r.state === "paused" || r.state === "error"))),
        { id, name: target, status: "starting", total: null, completed: 0, state: "downloading", error: null },
      ]);
      if (!modelName) setName("");
    } catch (e) {
      setError(toAppError(e).message);
    }
  };

  const pause = async (row: PullRow) => {
    setPulls((rows) => rows.map((r) => (r.id === row.id ? { ...r, state: "paused", error: null } : r)));
    try {
      await api.cancelPull(row.id);
    } catch (e) {
      setError(toAppError(e).message);
    }
  };

  const resume = async (row: PullRow) => {
    setError(null);
    try {
      const id = await api.pullModel(row.name);
      setPulls((rows) =>
        rows.map((r) =>
          r.id === row.id
            ? { ...r, id, state: "downloading", status: "starting", error: null }
            : r,
        ),
      );
    } catch (e) {
      setError(toAppError(e).message);
    }
  };

  const cancel = async (row: PullRow) => {
    try {
      if (row.state === "downloading") await api.cancelPull(row.id);
      setPulls((rows) => rows.filter((r) => r.id !== row.id));
    } catch (e) {
      setError(toAppError(e).message);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-[0.95rem] font-semibold">
            <Boxes className="size-4 text-accent-text" /> {t("ollamaModels.title")}
          </h3>
          <p className="mt-1 max-w-[65ch] text-[0.82rem] leading-relaxed text-muted">{t("ollamaModels.intro")}</p>
        </div>
        <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={loading}>
          {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />} {t("ollamaModels.refresh")}
        </Button>
      </div>

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <Input
          aria-label={t("ollamaModels.pullPlaceholder")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("ollamaModels.pullPlaceholder")}
          spellCheck={false}
          className="font-mono"
        />
        <Button variant="accent" type="submit" disabled={!name.trim()}>
          <Download /> {t("ollamaModels.pull")}
        </Button>
      </form>

      {error ? (
        <p role="alert" className="rounded-[var(--radius)] border border-danger/40 bg-danger/10 px-3 py-2 text-[0.82rem] text-danger">
          {error}
        </p>
      ) : null}

      {pulls.length ? (
        <ul className="flex flex-col gap-2">
          {pulls.map((r) => {
            const pct =
              r.total && r.total > 0 ? Math.min(100, Math.round((r.completed / r.total) * 100)) : r.state === "done" ? 100 : 0;
            return (
              <li key={`${r.id}:${r.name}`} className="rounded-[var(--radius)] border border-border bg-surface px-3 py-2 text-[0.8rem]">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-mono font-medium">{r.name}</span>
                  <span
                    className={cn(
                      "shrink-0 text-[0.74rem]",
                      r.state === "done"
                        ? "text-ok"
                        : r.state === "error"
                          ? "text-danger"
                          : r.state === "paused"
                            ? "text-warn"
                            : "text-accent-text",
                    )}
                  >
                    {r.state === "done"
                      ? t("ollamaModels.done")
                      : r.state === "paused"
                        ? t("hubs.status.paused")
                        : r.state === "error"
                          ? r.error ?? t("hubs.status.error")
                          : r.status}
                  </span>
                  {r.state === "downloading" ? (
                    <Button size="icon-sm" variant="ghost" aria-label={t("hubs.pause")} title={t("hubs.pause")} onClick={() => void pause(r)}>
                      <Pause />
                    </Button>
                  ) : null}
                  {r.state === "paused" || r.state === "error" ? (
                    <Button size="icon-sm" variant="ghost" aria-label={t("hubs.resume")} title={t("hubs.resume")} onClick={() => void resume(r)}>
                      <Play />
                    </Button>
                  ) : null}
                  <Button size="icon-sm" variant="ghost" aria-label={t("hubs.cancel")} title={t("hubs.cancel")} onClick={() => void cancel(r)}>
                    <Square />
                  </Button>
                </div>
                {r.state === "downloading" || r.state === "paused" ? (
                  <>
                    <div
                      role="progressbar"
                      aria-label={r.name}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={pct}
                      className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-border"
                    >
                      <div
                        className={cn("cf-grow h-full rounded-full transition-[width]", r.state === "paused" ? "bg-warn" : "bg-accent")}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <p className="mt-1 text-right text-[0.74rem] text-faint tabular-nums">
                      {r.total ? `${formatBytes(r.completed)} / ${formatBytes(r.total)} · ${pct} %` : t("ollamaModels.starting")}
                    </p>
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      <div className="flex flex-col gap-2">
        <h4 className="text-[0.72rem] font-semibold tracking-wider text-faint uppercase">
          {t("ollamaModels.installed")}
        </h4>
        {models === null ? (
          <p className="flex items-center gap-2 text-[0.82rem] text-muted">
            <Loader2 className="size-3.5 animate-spin" /> {t("common.loading")}
          </p>
        ) : models.length === 0 ? (
          <p className="text-[0.82rem] text-muted">{t("ollamaModels.none")}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-[var(--radius)] border border-border">
            {models.map((m) => (
              <li key={m.name} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[0.82rem]">
                <span className="min-w-0 flex-1 truncate font-mono">{m.name}</span>
                {m.parameterSize ? <span className="shrink-0 rounded bg-accent-soft px-1.5 py-px text-[0.72rem] text-accent-text">{m.parameterSize}</span> : null}
                {m.quantization ? <span className="shrink-0 font-mono text-[0.72rem] text-faint">{m.quantization}</span> : null}
                {m.family ? <span className="shrink-0 text-[0.72rem] text-faint">{m.family}</span> : null}
                <span className="shrink-0 text-[0.74rem] text-faint tabular-nums">{formatBytes(m.size)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
