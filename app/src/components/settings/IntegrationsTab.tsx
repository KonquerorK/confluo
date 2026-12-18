/**
 * Onglet « Intégrations » : registre modulaire — une carte par client ou
 * fournisseur, générée depuis `lib/integrations.ts` :
 * - clients CLI auto-configurés (free-pi, pi) : provider `confluo` écrit dans
 *   leur `models.json` (sauvegarde `.bak`) ;
 * - clients MCP (Rovo Dev) : Confluo s'expose comme serveur MCP ;
 * - clients API compatibles OpenAI (Claw, opencode, Continue, Cline, SDK) :
 *   extraits prêts à copier ;
 * - fournisseurs personnalisés ajoutés depuis l'onglet, sans modifier le code.
 * Chaque carte affiche son état et propose un bouton « Tester ».
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Plus,
  Search,
  Terminal,
  Trash2,
  Wand2,
  XCircle,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api, toAppError } from "@/lib/api";
import type {
  EndpointTest,
  IntegrationInfo,
  IntegrationTestResult,
  RovoStatus,
} from "@/lib/contract";
import {
  INTEGRATION_CATALOG,
  buildSnippets,
  loadCustomIntegrations,
  makeCustomIntegration,
  saveCustomIntegrations,
  type CustomIntegration,
  type IntegrationSpec,
} from "@/lib/integrations";
import { useModels, useServerStatus } from "@/lib/queries";
import { cn, copyText } from "@/lib/utils";
import { Button } from "../ui/button";
import { Field, Input } from "../ui/input";
import { AgentProviders } from "./AgentProviders";

const INTEGRATIONS_KEY = ["integrations"] as const;
const ROVO_KEY = ["rovodev-status"] as const;

function CopyBlock({ code, label }: { code: string; label?: string }) {
  const { t } = useTranslation();
  const [done, setDone] = useState(false);
  return (
    <div className="group relative mt-2 rounded-[var(--radius)] border border-border bg-[var(--code-bg)]">
      {label ? (
        <div className="border-b border-border px-3 py-1 text-[0.72rem] font-medium tracking-wide text-faint uppercase">
          {label}
        </div>
      ) : null}
      <pre className="overflow-x-auto px-3 py-2 pr-10 font-mono text-[0.8rem] leading-relaxed whitespace-pre">
        {code}
      </pre>
      <Button
        size="icon-sm"
        variant="ghost"
        className="absolute top-1.5 right-1.5"
        aria-label={t("common.copy")}
        onClick={() =>
          void copyText(code).then((ok) => {
            if (!ok) return;
            setDone(true);
            setTimeout(() => setDone(false), 1200);
          })
        }
      >
        {done ? <Check className="text-ok" /> : <Copy />}
      </Button>
    </div>
  );
}

function Card({
  title,
  badge,
  children,
  delay = 0,
}: {
  title: ReactNode;
  badge?: ReactNode;
  children: ReactNode;
  delay?: number;
}) {
  return (
    <section
      className="cf-enter rounded-[calc(var(--radius)+2px)] border border-border bg-surface p-3.5 transition-colors hover:border-border-strong"
      style={{ animationDelay: `${delay}ms` }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-[0.92rem] font-semibold [&_svg]:size-4 [&_svg]:text-muted">
          {title}
        </h3>
        <div className="flex flex-wrap items-center gap-1.5">{badge}</div>
      </div>
      <div className="mt-1.5 text-[0.84rem] text-muted">{children}</div>
    </section>
  );
}

function Badge({
  tone,
  children,
}: {
  tone: "ok" | "warn" | "muted" | "accent";
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[0.72rem] font-medium whitespace-nowrap",
        tone === "ok" && "border-ok/40 bg-ok/10 text-ok",
        tone === "warn" && "border-warn/40 bg-warn/10 text-warn",
        tone === "muted" && "border-border bg-surface-2 text-faint",
        tone === "accent" && "border-accent/40 bg-accent-soft text-accent-text",
      )}
    >
      {children}
    </span>
  );
}

/** Liste de contrôles renvoyés par `test_integration`. */
function ChecksList({ result }: { result: IntegrationTestResult }) {
  const { t } = useTranslation();
  return (
    <ul className="mt-2 flex flex-col gap-1 rounded-[var(--radius)] border border-border bg-bg/40 px-2.5 py-2 text-[0.78rem]">
      <li className={cn("flex items-center gap-1.5 font-medium", result.ok ? "text-ok" : "text-danger")}>
        {result.ok ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}
        {result.ok ? t("integrations.testOk") : t("integrations.testFailed")}
      </li>
      {result.checks.map((c) => (
        <li key={c.key} className="flex items-start gap-1.5">
          {c.ok ? (
            <Check className="mt-0.5 size-3 shrink-0 text-ok" />
          ) : (
            <XCircle className="mt-0.5 size-3 shrink-0 text-danger" />
          )}
          <span className="text-muted">{t(`integrations.checks.${c.key}`)}</span>
          {c.detail ? (
            <span className="min-w-0 truncate font-mono text-[0.72rem] text-faint" title={c.detail}>
              {c.detail}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function EndpointResult({ result }: { result: EndpointTest }) {
  const { t } = useTranslation();
  return (
    <p
      className={cn(
        "mt-2 flex flex-wrap items-center gap-1.5 rounded-[var(--radius)] border px-2.5 py-1.5 text-[0.78rem]",
        result.ok
          ? "border-ok/40 bg-ok/10 text-ok"
          : "border-danger/40 bg-danger/10 text-danger",
      )}
    >
      {result.ok ? <CheckCircle2 className="size-3.5 shrink-0" /> : <XCircle className="size-3.5 shrink-0" />}
      {result.ok
        ? t("integrations.endpointOk", { count: result.models ?? 0 })
        : `${t("integrations.endpointFailed")}${result.error ? ` — ${result.error}` : ""}`}
    </p>
  );
}

function TestResultArea({
  result,
}: {
  result?: IntegrationTestResult | EndpointTest | null;
}) {
  if (!result) return null;
  if ("checks" in result) return <ChecksList result={result} />;
  return <EndpointResult result={result} />;
}

function StatusBadge({ info }: { info: IntegrationInfo | undefined }) {
  const { t } = useTranslation();
  if (info?.configured)
    return (
      <Badge tone="ok">
        <CheckCircle2 className="size-3" /> {t("integrations.configured")}
      </Badge>
    );
  if (info?.detected) return <Badge tone="warn">{t("integrations.detected")}</Badge>;
  return <Badge tone="muted">{t("integrations.notDetected")}</Badge>;
}

function AutoCard({
  spec,
  info,
  delay,
}: {
  spec: IntegrationSpec;
  info: IntegrationInfo | undefined;
  delay: number;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const configure = useMutation({
    mutationFn: () => api.configureIntegration(spec.id),
    onSuccess: (next) =>
      qc.setQueryData<IntegrationInfo[]>(INTEGRATIONS_KEY, (list) =>
        (list ?? []).map((i) => (i.id === next.id ? next : i)),
      ),
  });
  const test = useMutation({ mutationFn: () => api.testIntegration(spec.id) });
  return (
    <Card
      title={
        <>
          <Terminal /> {spec.name}
        </>
      }
      badge={
        <>
          <Badge tone="muted">{t("integrations.categories.cli")}</Badge>
          <StatusBadge info={info} />
        </>
      }
      delay={delay}
    >
      <p>{t(spec.descKey, { name: spec.name })}</p>
      {info ? <p className="mt-1 font-mono text-[0.76rem] text-faint">{info.configPath}</p> : null}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <Button variant="accent" size="sm" onClick={() => configure.mutate()} disabled={configure.isPending}>
          <Wand2 /> {info?.configured ? t("integrations.reconfigure") : t("integrations.autoConfigure")}
        </Button>
        <Button variant="outline" size="sm" onClick={() => test.mutate()} disabled={test.isPending}>
          {t("integrations.test")}
        </Button>
        {configure.isSuccess ? <span className="text-[0.8rem] text-ok">{t("integrations.done")}</span> : null}
        {configure.isError ? (
          <span role="alert" className="text-[0.8rem] text-danger">
            {toAppError(configure.error).message}
          </span>
        ) : null}
      </div>
      {test.isError ? (
        <p role="alert" className="mt-2 text-[0.8rem] text-danger">
          {toAppError(test.error).message}
        </p>
      ) : null}
      <TestResultArea result={test.data} />
      {info?.configured && spec.bin ? (
        <CopyBlock code={`${spec.bin}\n# ${t("integrations.piThen")}`} />
      ) : null}
    </Card>
  );
}

function RovoCard({ delay }: { delay: number }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data: rovo } = useQuery({ queryKey: ROVO_KEY, queryFn: api.rovodevStatus });
  const [command, setCommand] = useState("confluo");
  const configure = useMutation({
    mutationFn: () => api.configureRovodevMcp(command.trim() || "confluo"),
    onSuccess: (next) => qc.setQueryData<RovoStatus>(ROVO_KEY, next),
  });
  const test = useMutation({ mutationFn: () => api.testIntegration("rovodev") });
  const badge = rovo?.mcpConfigured ? (
    <Badge tone="ok">
      <CheckCircle2 className="size-3" /> {t("integrations.rovoMcpConfigured")}
    </Badge>
  ) : rovo?.acliFound ? (
    <Badge tone="warn">{t("integrations.detected")}</Badge>
  ) : (
    <Badge tone="muted">{t("integrations.notDetected")}</Badge>
  );
  return (
    <Card
      title={
        <>
          <Terminal /> Rovo Dev
        </>
      }
      badge={
        <>
          <Badge tone="muted">{t("integrations.categories.mcp")}</Badge>
          {badge}
        </>
      }
      delay={delay}
    >
      <p>{t("integrations.rovoText")}</p>
      {rovo ? (
        <div className="mt-2 space-y-2">
          <ul className="space-y-1 text-[0.8rem]">
            <li className="flex flex-wrap items-center gap-2">
              <span className={rovo.acliFound ? "text-ok" : "text-danger"}>
                {rovo.acliFound ? t("integrations.rovoAcliFound") : t("integrations.rovoAcliMissing")}
              </span>
              {rovo.acliPath ? (
                <span className="font-mono text-[0.72rem] text-faint">{rovo.acliPath}</span>
              ) : null}
              {rovo.account ? (
                <span className="font-mono text-[0.72rem] text-faint">{rovo.account}</span>
              ) : null}
            </li>
          </ul>
          {rovo.quotaIssue ? (
            <div
              role="alert"
              className="rounded border border-warn/40 bg-warn/10 px-2.5 py-2 text-[0.8rem] text-warn"
            >
              <div className="font-medium">{t("integrations.rovoQuota")}</div>
              <div className="mt-0.5 break-words">{rovo.quotaIssue}</div>
              <div className="mt-1 text-[0.75rem] text-muted">{t("integrations.rovoQuotaExplain")}</div>
            </div>
          ) : rovo.lastError ? (
            <p className="text-[0.78rem] text-faint">
              {t("integrations.rovoLastError")} <span className="font-mono">{rovo.lastError}</span>
            </p>
          ) : null}
          <div className="rounded-[var(--radius)] border border-border bg-surface-2 p-2.5">
            <div className="text-[0.82rem] font-medium">{t("integrations.rovoMcpTitle")}</div>
            <p className="mt-0.5 text-[0.78rem] text-muted">{t("integrations.rovoMcpText")}</p>
            <p className="mt-1 font-mono text-[0.72rem] text-faint">{rovo.mcpPath}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Input
                aria-label={t("integrations.rovoCommand")}
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                className="h-8 w-52 font-mono text-[0.8rem]"
                spellCheck={false}
              />
              <Button
                size="sm"
                variant="accent"
                onClick={() => configure.mutate()}
                disabled={configure.isPending}
              >
                <Wand2 /> {rovo.mcpConfigured ? t("integrations.reconfigure") : t("integrations.rovoMcpButton")}
              </Button>
              <Button size="sm" variant="outline" onClick={() => test.mutate()} disabled={test.isPending}>
                {t("integrations.test")}
              </Button>
              {configure.isSuccess ? <span className="text-[0.8rem] text-ok">{t("integrations.done")}</span> : null}
              {configure.isError ? (
                <span role="alert" className="text-[0.8rem] text-danger">
                  {toAppError(configure.error).message}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
      {test.isError ? (
        <p role="alert" className="mt-2 text-[0.8rem] text-danger">
          {toAppError(test.error).message}
        </p>
      ) : null}
      <TestResultArea result={test.data} />
    </Card>
  );
}

function ApiCard({
  title,
  desc,
  base,
  apiKey,
  model,
  docs,
  variant,
  delay,
  onRemove,
}: {
  title: string;
  desc: string;
  base: string;
  apiKey: string;
  model: string;
  docs?: string;
  variant: "claw" | "generic" | "custom";
  delay: number;
  onRemove?: () => void;
}) {
  const { t } = useTranslation();
  const test = useMutation({ mutationFn: () => api.testOpenAiEndpoint(base, apiKey) });
  const snippets = buildSnippets(base, apiKey, model);
  const { data: status } = useServerStatus(variant !== "custom");
  return (
    <Card
      title={
        <>
          <Terminal /> {title}
        </>
      }
      badge={
        <>
          <Badge tone={variant === "custom" ? "accent" : "muted"}>
            {variant === "custom" ? t("integrations.categories.custom") : t("integrations.categories.api")}
          </Badge>
          <Badge tone="muted">{t("integrations.manual")}</Badge>
          {variant !== "custom" && status && !status.running ? (
            <Badge tone="warn">{t("integrations.serverOffShort")}</Badge>
          ) : null}
        </>
      }
      delay={delay}
    >
      <p>{desc}</p>
      {docs ? (
        <p className="mt-1 truncate font-mono text-[0.72rem] text-faint" title={docs}>
          {docs}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => test.mutate()} disabled={test.isPending}>
          {t("integrations.test")}
        </Button>
        {onRemove ? (
          <Button variant="ghost" size="sm" onClick={onRemove}>
            <Trash2 /> {t("common.delete")}
          </Button>
        ) : null}
        {test.isSuccess ? <span className="text-[0.78rem] text-ok">{t("integrations.tested")}</span> : null}
        {test.isError ? (
          <span role="alert" className="text-[0.78rem] text-danger">
            {toAppError(test.error).message}
          </span>
        ) : null}
      </div>
      <TestResultArea result={test.data} />
      {variant === "claw" ? (
        <>
          <CopyBlock label={t("integrations.session")} code={snippets.session} />
          <CopyBlock label={t("integrations.permanent")} code={snippets.permanent} />
          <p className="mt-2 text-[0.78rem] text-faint">{t("integrations.clawHint")}</p>
        </>
      ) : (
        <>
          <CopyBlock label="variables (PowerShell)" code={snippets.permanent} />
          <CopyBlock label="curl" code={snippets.curl} />
          <CopyBlock label="Python (openai)" code={snippets.sdk} />
        </>
      )}
    </Card>
  );
}

function CustomForm({ onAdd }: { onAdd: (c: CustomIntegration, apiKey: string) => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    if (!name.trim()) {
      setError(t("integrations.custom.errName"));
      return;
    }
    if (!/^https?:\/\//.test(baseUrl.trim())) {
      setError(t("integrations.custom.errUrl"));
      return;
    }
    if (!model.trim()) {
      setError(t("integrations.custom.errModel"));
      return;
    }
    setError(null);
    onAdd(makeCustomIntegration(name, baseUrl, model), apiKey.trim());
    setName("");
    setBaseUrl("");
    setModel("");
    setApiKey("");
  };

  return (
    <section className="rounded-[calc(var(--radius)+2px)] border border-dashed border-border-strong bg-surface p-3.5">
      <h3 className="flex items-center gap-2 text-[0.9rem] font-semibold">
        <Plus className="size-4 text-accent-text" /> {t("integrations.custom.title")}
      </h3>
      <p className="mt-1 text-[0.8rem] text-muted">{t("integrations.custom.intro")}</p>
      <div className="mt-2 flex flex-col gap-1.5">
        <Field label={t("integrations.custom.name")} htmlFor="ci-name">
          <Input
            id="ci-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Mon fournisseur"
            maxLength={48}
          />
        </Field>
        <Field label={t("integrations.custom.baseUrl")} htmlFor="ci-url">
          <Input
            id="ci-url"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.exemple.fr/v1"
            className="font-mono"
            spellCheck={false}
          />
        </Field>
        <Field label={t("integrations.custom.model")} htmlFor="ci-model">
          <Input
            id="ci-model"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="modele-1"
            className="font-mono"
            spellCheck={false}
          />
        </Field>
        <Field label={t("integrations.custom.apiKey")} hint={t("integrations.custom.apiKeyHint")} htmlFor="ci-key">
          <Input
            id="ci-key"
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="sk-…"
            className="font-mono"
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-[0.8rem] text-danger">
          {error}
        </p>
      ) : null}
      <div className="mt-2.5 flex justify-end">
        <Button variant="accent" size="sm" onClick={submit}>
          <Plus /> {t("integrations.custom.add")}
        </Button>
      </div>
    </section>
  );
}

type Filter = "all" | IntegrationSpec["category"] | "custom";

export function IntegrationsTab() {
  const { t } = useTranslation();
  const { data: status } = useServerStatus();
  const { data: models = [] } = useModels();
  const { data: integrations = [] } = useQuery({
    queryKey: INTEGRATIONS_KEY,
    queryFn: api.listIntegrations,
  });
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [customs, setCustoms] = useState<CustomIntegration[]>(() => loadCustomIntegrations());
  const [customKeys, setCustomKeys] = useState<Record<string, string>>({});
  const [showForm, setShowForm] = useState(false);

  const base = status?.url ?? `http://127.0.0.1:${status?.port ?? 11500}/v1`;
  const key = status?.requireToken ? "<jeton-confluo>" : "confluo-local";
  const model = models[0]?.id ?? "ollama/llama3.2";

  const addCustom = (c: CustomIntegration, apiKey: string) => {
    const next = [...customs, c];
    setCustoms(next);
    saveCustomIntegrations(next);
    if (apiKey) setCustomKeys((k) => ({ ...k, [c.id]: apiKey }));
    setShowForm(false);
    setFilter("custom");
  };

  const removeCustom = (id: string) => {
    const next = customs.filter((c) => c.id !== id);
    setCustoms(next);
    saveCustomIntegrations(next);
  };

  const q = search.trim().toLowerCase();
  const specs = INTEGRATION_CATALOG.filter((s) => {
    if (filter !== "all" && filter !== "custom" && s.category !== filter) return false;
    if (filter === "custom") return false;
    if (!q) return true;
    const desc = t(s.descKey, { name: s.name }).toLowerCase();
    return s.name.toLowerCase().includes(q) || desc.includes(q) || s.category.includes(q);
  });
  const shownCustoms = customs.filter(
    (c) =>
      (filter === "all" || filter === "custom") &&
      (!q ||
        c.name.toLowerCase().includes(q) ||
        c.baseUrl.toLowerCase().includes(q) ||
        c.model.toLowerCase().includes(q)),
  );

  const filters: { id: Filter; label: string }[] = [
    { id: "all", label: t("integrations.categories.all") },
    { id: "cli", label: t("integrations.categories.cli") },
    { id: "mcp", label: t("integrations.categories.mcp") },
    { id: "api", label: t("integrations.categories.api") },
    { id: "custom", label: t("integrations.categories.custom") },
  ];

  const nothing = specs.length === 0 && shownCustoms.length === 0;
  let cardIndex = 0;

  return (
    <div className="space-y-3 pb-4">
      <p className="text-[0.84rem] text-muted">{t("integrations.intro")}</p>

      {status && !status.running ? (
        <p
          role="alert"
          className="flex items-center gap-2 rounded border border-warn/40 bg-warn/10 px-3 py-1.5 text-[0.82rem] text-warn"
        >
          <AlertTriangle className="size-4 shrink-0" /> {t("integrations.serverOff")}
        </p>
      ) : null}

      <div className="grid grid-cols-2 gap-2 rounded-[var(--radius)] border border-border bg-surface-2 p-3 text-[0.82rem]">
        <div>
          <div className="text-faint">{t("server.url")}</div>
          <div className="mt-0.5 font-mono break-all">{base}</div>
        </div>
        <div>
          <div className="text-faint">{t("integrations.apiKey")}</div>
          <div className="mt-0.5 font-mono">{key}</div>
          {status?.requireToken ? (
            <div className="mt-0.5 text-faint">{t("integrations.tokenHint")}</div>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
          <Input
            aria-label={t("integrations.searchPlaceholder")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("integrations.searchPlaceholder")}
            className="pl-8"
            spellCheck={false}
          />
        </div>
        <Button size="sm" variant="outline" onClick={() => setShowForm((v) => !v)}>
          <Plus /> {t("integrations.custom.title")}
        </Button>
      </div>

      <div role="tablist" aria-label={t("integrations.categories.all")} className="flex flex-wrap gap-1">
        {filters.map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={filter === f.id}
            onClick={() => setFilter(f.id)}
            className={cn(
              "cf-press rounded-[var(--radius)] border px-2.5 py-1 text-[0.78rem] transition-colors",
              filter === f.id
                ? "border-accent/50 bg-accent-soft text-accent-text"
                : "border-border text-muted hover:text-fg",
            )}
          >
            {f.label}
          </button>
        ))}
      </div>

      {showForm ? <CustomForm onAdd={addCustom} /> : null}

      {nothing ? (
        <p className="rounded-[var(--radius)] border border-dashed border-border px-3 py-4 text-[0.84rem] text-muted">
          {t("integrations.noMatch")}
        </p>
      ) : null}

      <div className="flex flex-col gap-3">
        {specs.map((spec) => {
          const delay = (cardIndex++ % 6) * 40;
          if (spec.kind === "auto") {
            const info = integrations.find((i) => i.id === spec.id);
            return <AutoCard key={spec.id} spec={spec} info={info} delay={delay} />;
          }
          if (spec.kind === "mcp") return <RovoCard key={spec.id} delay={delay} />;
          const desc = t(spec.descKey, { name: spec.name });
          if (spec.kind === "snippet") {
            return (
              <ApiCard
                key={spec.id}
                title={spec.name}
                desc={desc}
                base={base}
                apiKey={key}
                model={model}
                docs={spec.docs}
                variant="claw"
                delay={delay}
              />
            );
          }
          return (
            <ApiCard
              key={spec.id}
              title={spec.name}
              desc={desc}
              base={base}
              apiKey={key}
              model={model}
              docs={spec.docs}
              variant="generic"
              delay={delay}
            />
          );
        })}
        {shownCustoms.map((c) => (
          <ApiCard
            key={c.id}
            title={c.name}
            desc={t("integrations.custom.cardDesc", { base: c.baseUrl, model: c.model || "—" })}
            base={c.baseUrl}
            apiKey={customKeys[c.id] || "confluo-local"}
            model={c.model || model}
            variant="custom"
            delay={(cardIndex++ % 6) * 40}
            onRemove={() => removeCustom(c.id)}
          />
        ))}
      </div>

      <AgentProviders />
    </div>
  );
}
