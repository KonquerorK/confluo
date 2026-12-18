/**
 * Onglet « Diagnostics » : journal des dernières requêtes (Chat direct, Code
 * direct et passerelle locale — jamais de prompt ni de clé, erreurs
 * redactées), test d'un fournisseur (statut, modèles, hôte, clé présente) et
 * copie d'une requête équivalente en curl avec la clé masquée.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  Play,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api, toAppError } from "@/lib/api";
import type { ProviderEntry, ProviderTestResult, RequestRecord } from "@/lib/contract";
import { useProviders } from "@/lib/queries";
import { cn, copyText } from "@/lib/utils";
import { Button } from "../ui/button";

const REQUESTS_KEY = ["requests"] as const;

function routeLabel(r: RequestRecord, t: TFunction): string {
  if (r.client === "chat") return t("diagnostics.routeChat");
  if (r.client === "code") return t("diagnostics.routeCode");
  if (r.client === "gateway") return t("diagnostics.routeGateway");
  return r.client ?? t("diagnostics.routeGateway");
}

function hostOf(provider: ProviderEntry | undefined): string {
  const raw = provider?.config.baseUrl ?? "";
  if (!raw) return "—";
  try {
    return new URL(raw).host;
  } catch {
    return raw;
  }
}

function formatWhen(ts: string, locale: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleString(locale, {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function curlFor(r: RequestRecord, baseUrl: string | null | undefined): string {
  const base = (baseUrl ?? `https://api.${r.source}.test/v1`).replace(/\/+$/, "");
  const body = JSON.stringify({
    model: r.model,
    messages: [{ role: "user", content: "Bonjour" }],
    stream: false,
  });
  return [
    `curl -sS ${base}/chat/completions \\`,
    `  -H "Authorization: Bearer <clé ${r.source}>" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '${body}'`,
  ].join("\n");
}

function StatusPill({ status, label }: { status: string; label: string }) {
  const ok = status === "ok";
  const cancelled = status === "cancelled";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[0.7rem] font-medium whitespace-nowrap",
        ok && "border-ok/40 bg-ok/10 text-ok",
        cancelled && "border-border bg-surface-2 text-faint",
        !ok && !cancelled && "border-danger/40 bg-danger/10 text-danger",
      )}
    >
      {ok ? <CheckCircle2 className="size-3" /> : <AlertTriangle className="size-3" />}
      {label}
    </span>
  );
}

export function DiagnosticsTab() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const providers = useProviders();
  const [selected, setSelected] = useState<string>("");
  const [result, setResult] = useState<ProviderTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const requests = useQuery({
    queryKey: REQUESTS_KEY,
    queryFn: () => api.listRequests(50),
  });

  const clear = useMutation({
    mutationFn: () => api.clearRequests(),
    onSuccess: () => qc.invalidateQueries({ queryKey: REQUESTS_KEY }),
  });

  const test = useMutation({
    mutationFn: (id: string) => api.testProvider(id),
    onMutate: () => {
      setResult(null);
      setTestError(null);
    },
    onSuccess: (r) => setResult(r),
    onError: (e) => setTestError(toAppError(e).message),
  });

  const list = providers.data ?? [];
  const current = list.find((p) => p.config.id === selected) ?? list[0];
  const byId = new Map(list.map((p) => [p.config.id, p]));

  const copyCurl = async (r: RequestRecord) => {
    const ok = await copyText(curlFor(r, byId.get(r.source)?.config.baseUrl));
    if (ok) {
      setCopiedId(r.id);
      setTimeout(() => setCopiedId((id) => (id === r.id ? null : id)), 1500);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-[0.95rem] font-semibold">
            <Activity className="size-4 text-muted" /> {t("diagnostics.title")}
          </h2>
          <p className="mt-1 max-w-xl text-[0.82rem] text-muted">{t("diagnostics.intro")}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => qc.invalidateQueries({ queryKey: REQUESTS_KEY })}
            data-tip={t("diagnostics.refresh")}
          >
            <RefreshCw className="size-3.5" /> {t("diagnostics.refresh")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={clear.isPending || (requests.data?.length ?? 0) === 0}
            onClick={() => clear.mutate()}
          >
            <Trash2 className="size-3.5" /> {t("diagnostics.clear")}
          </Button>
        </div>
      </header>

      <section className="rounded-[var(--radius)] border border-border bg-surface p-3">
        <h3 className="text-[0.82rem] font-semibold">{t("diagnostics.testTitle")}</h3>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <select
            aria-label={t("diagnostics.testSelect")}
            className="h-8 rounded-[var(--radius)] border border-border bg-bg px-2 text-[0.82rem]"
            value={current?.config.id ?? ""}
            onChange={(e) => {
              setSelected(e.target.value);
              setResult(null);
              setTestError(null);
            }}
          >
            {list.map((p) => (
              <option key={p.config.id} value={p.config.id}>
                {p.config.displayName || p.config.id}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            disabled={!current || test.isPending}
            onClick={() => current && test.mutate(current.config.id)}
          >
            <Play className="size-3.5" /> {test.isPending ? t("diagnostics.testing") : t("diagnostics.testButton")}
          </Button>
        </div>
        {current ? (
          <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[0.78rem] text-muted">
            <div className="flex gap-1">
              <dt>{t("diagnostics.host")} :</dt>
              <dd className="font-mono text-fg">{hostOf(current)}</dd>
            </div>
            <div className="flex gap-1">
              <dt>{t("diagnostics.key")} :</dt>
              <dd className="text-fg">
                {current.hasApiKey
                  ? t("diagnostics.keyPresent")
                  : current.config.local
                    ? t("diagnostics.keyNotRequired")
                    : t("diagnostics.keyMissing")}
              </dd>
            </div>
          </dl>
        ) : null}
        {result ? (
          <p
            role="status"
            className={cn(
              "mt-2 flex items-start gap-1.5 rounded border px-2 py-1.5 text-[0.8rem]",
              result.ok
                ? "border-ok/40 bg-ok/10 text-ok"
                : "border-danger/40 bg-danger/10 text-danger",
            )}
          >
            {result.ok ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />}
            <span className="min-w-0 break-words">
              {result.ok
                ? t("diagnostics.testOk", { count: result.modelCount ?? result.models?.length ?? 0 })
                : `${t("diagnostics.testError")}${result.error ? ` — ${result.error.code}: ${result.error.message}` : ""}`}
              {result.ok && result.models && result.models.length > 0 ? (
                <span className="mt-0.5 block font-mono text-[0.72rem] opacity-80">
                  {result.models.slice(0, 4).join(", ")}
                </span>
              ) : null}
            </span>
          </p>
        ) : null}
        {testError ? (
          <p role="alert" className="mt-2 rounded border border-danger/40 bg-danger/10 px-2 py-1.5 text-[0.8rem] text-danger">
            {testError}
          </p>
        ) : null}
      </section>

      <section className="flex flex-col gap-1.5">
        {requests.isLoading ? (
          <p className="text-[0.82rem] text-muted">{t("common.loading")}</p>
        ) : (requests.data?.length ?? 0) === 0 ? (
          <p className="rounded-[var(--radius)] border border-dashed border-border px-3 py-6 text-center text-[0.82rem] text-faint">
            {t("diagnostics.empty")}
          </p>
        ) : (
          requests.data!.map((r) => {
            const provider = byId.get(r.source);
            const tokens =
              r.inputTokens == null && r.outputTokens == null
                ? "—"
                : `${r.inputTokens ?? "—"} → ${r.outputTokens ?? "—"}`;
            return (
              <article
                key={r.id}
                className="rounded-[var(--radius)] border border-border bg-surface px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.78rem]">
                  <span className="font-mono text-faint">{formatWhen(r.ts, i18n.language)}</span>
                  <span className="rounded-full border border-border bg-surface-2 px-2 py-0.5 text-[0.7rem] text-muted">
                    {routeLabel(r, t)}
                  </span>
                  <StatusPill
                    status={r.status}
                    label={
                      r.status === "ok"
                        ? t("diagnostics.statusOk")
                        : r.status === "cancelled"
                          ? t("diagnostics.statusCancelled")
                          : t("diagnostics.statusError")
                    }
                  />
                  <span className="min-w-0 font-mono font-medium break-all">
                    {`${r.source}/${r.model}`}
                  </span>
                  <span className="ml-auto flex items-center gap-2 text-faint">
                    {r.latencyMs != null ? <span>{t("diagnostics.latencyValue", { value: r.latencyMs })}</span> : null}
                    <span data-tip={t("diagnostics.tokens")}>
                      {t("diagnostics.tokensShort", { value: tokens })}
                    </span>
                    <span
                      className={cn(
                        "rounded-full border px-1.5 py-0.5 text-[0.68rem]",
                        provider?.hasApiKey
                          ? "border-ok/40 bg-ok/10 text-ok"
                          : "border-border bg-bg text-faint",
                      )}
                    >
                      {provider?.hasApiKey
                        ? t("diagnostics.keyPresent")
                        : provider?.config.local
                          ? t("diagnostics.keyNotRequired")
                          : t("diagnostics.keyMissing")}
                    </span>
                    <span className="font-mono text-[0.7rem]">{hostOf(provider)}</span>
                    <button
                      type="button"
                      className="cf-press inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[0.7rem] text-muted hover:text-fg"
                      onClick={() => void copyCurl(r)}
                    >
                      <ClipboardCopy className="size-3" />
                      {copiedId === r.id ? t("diagnostics.copied") : t("diagnostics.copyCurl")}
                    </button>
                  </span>
                </div>
                {r.errorRedacted ? (
                  <p className="mt-1 rounded bg-danger/10 px-2 py-1 font-mono text-[0.72rem] break-words text-danger">
                    {t("diagnostics.errorLabel")} : {r.errorRedacted}
                  </p>
                ) : null}
              </article>
            );
          })
        )}
      </section>
    </div>
  );
}

// Réexport utilitaire pour les tests (clé de requête React Query).
export { REQUESTS_KEY, curlFor, hostOf, routeLabel };
