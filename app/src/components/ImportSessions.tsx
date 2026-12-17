/**
 * Import des sessions d'autres clients (free-pi, pi, Rovo Dev) : liste les
 * sessions trouvées sur la machine, filtre par titre/dossier et les recopie
 * en conversations Confluo (réimporter rouvre la conversation existante).
 */
import { useQueryClient } from "@tanstack/react-query";
import { Clock, FolderOpen, History, Loader2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, toAppError } from "@/lib/api";
import type { ImportableSession, SessionSource } from "@/lib/contract";
import { keys } from "@/lib/queries";
import { useUi } from "@/lib/store";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Dialog, DialogContent } from "./ui/overlay";

const SOURCES: SessionSource[] = ["free-pi", "pi", "rovodev"];

function formatWhen(iso: string | null | undefined, locale: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(d);
  } catch {
    return iso;
  }
}

export function ImportSessionsDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const setActive = useUi((s) => s.setActiveConversation);
  const setMode = useUi((s) => s.setMode);
  const [sessions, setSessions] = useState<ImportableSession[] | null>(null);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setSessions(null);
    setError(null);
    setBusy(null);
    api
      .listImportableSessions()
      .then((list) => alive && setSessions(list))
      .catch((e: unknown) => {
        if (!alive) return;
        setError(toAppError(e).message);
        setSessions([]);
      });
    return () => {
      alive = false;
    };
  }, [open]);

  const filtered = useMemo(() => {
    if (!sessions) return [];
    const q = filter.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        (s.cwd ?? "").toLowerCase().includes(q),
    );
  }, [sessions, filter]);

  const open_ = async (s: ImportableSession) => {
    const key = `${s.source}:${s.id}`;
    setBusy(key);
    setError(null);
    try {
      const conv = await api.importSession(s.source, s.id);
      await qc.invalidateQueries({ queryKey: keys.allConversations });
      setMode("chat");
      setActive(conv.id);
      onClose();
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t("sessions.title")}
        description={t("sessions.intro")}
        className="h-[min(80vh,36rem)] w-[min(94vw,42rem)]"
      >
        <div className="px-3 pt-2 pb-3">
          <Input
            autoFocus
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t("sessions.filter")}
            aria-label={t("sessions.filter")}
          />
        </div>
        {error ? <p className="px-4 pb-2 text-[0.82rem] text-danger">{error}</p> : null}
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
          {sessions === null ? (
            <p className="flex items-center gap-2 px-1 py-4 text-[0.85rem] text-muted">
              <Loader2 className="size-4 animate-spin" /> {t("sessions.scanning")}
            </p>
          ) : filtered.length === 0 ? (
            <p className="px-1 py-4 text-[0.85rem] text-muted">
              {sessions.length === 0 ? t("sessions.none") : t("sessions.noResults")}
            </p>
          ) : (
            SOURCES.map((source) => {
              const list = filtered.filter((s) => s.source === source);
              if (list.length === 0) return null;
              return (
                <div key={source} className="mb-4">
                  <div className="flex items-center gap-2 px-1 pb-1.5">
                    <History className="size-3.5 text-accent-text" />
                    <span className="text-[0.72rem] font-semibold tracking-wider text-faint uppercase">
                      {t(`sessions.sources.${source}`)}
                    </span>
                    <span className="text-[0.72rem] text-faint tabular-nums">{list.length}</span>
                  </div>
                  <ul className="flex flex-col divide-y divide-border rounded-[var(--radius)] border border-border">
                    {list.map((s) => {
                      const key = `${s.source}:${s.id}`;
                      return (
                        <li key={key} className="flex items-center gap-3 px-3 py-2">
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[0.88rem] text-fg" title={s.title}>
                              {s.title}
                            </div>
                            <div className="flex items-center gap-3 truncate text-[0.72rem] text-faint">
                              {s.cwd ? (
                                <span className="flex min-w-0 items-center gap-1" title={s.cwd}>
                                  <FolderOpen className="size-3 shrink-0" />
                                  <span className="truncate font-mono">{s.cwd}</span>
                                </span>
                              ) : null}
                              {s.updatedAt ? (
                                <span className="flex shrink-0 items-center gap-1">
                                  <Clock className="size-3" />
                                  {formatWhen(s.updatedAt, i18n.language)}
                                </span>
                              ) : null}
                              <span className="shrink-0 tabular-nums">
                                {t("sessions.messages", { count: s.messageCount })}
                              </span>
                            </div>
                          </div>
                          <Button
                            size="sm"
                            variant="ghost"
                            className={cn(busy === key && "opacity-80")}
                            disabled={busy !== null}
                            onClick={() => void open_(s)}
                          >
                            {busy === key ? <Loader2 className="animate-spin" /> : null}
                            {t("sessions.import")}
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
