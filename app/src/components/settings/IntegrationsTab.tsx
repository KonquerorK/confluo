/**
 * Onglet « Intégrations » : brancher des clients tiers (agents CLI, IDE, SDK)
 * sur le serveur local compatible OpenAI de Confluo.
 * - free-pi / pi : configuration automatique (fournisseur `confluo` écrit dans
 *   `~/.<client>/agent/models.json`, sauvegarde `.bak`).
 * - claw et clients génériques : extraits à copier (base URL + clé).
 * - Rovo Dev : non pris en charge (modèles Atlassian uniquement).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, CheckCircle2, Copy, Terminal, Wand2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api, toAppError } from "@/lib/api";
import type { IntegrationInfo, RovoStatus } from "@/lib/contract";
import { useModels, useServerStatus } from "@/lib/queries";
import { cn, copyText } from "@/lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

const INTEGRATIONS_KEY = ["integrations"] as const;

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
      <pre className="overflow-x-auto px-3 py-2 pr-10 font-mono text-[0.8rem] leading-relaxed whitespace-pre">{code}</pre>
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
      <div className="flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-[0.92rem] font-semibold [&_svg]:size-4 [&_svg]:text-muted">{title}</h3>
        {badge}
      </div>
      <div className="mt-1.5 text-[0.84rem] text-muted">{children}</div>
    </section>
  );
}

function Badge({ tone, children }: { tone: "ok" | "warn" | "muted"; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[0.72rem] font-medium whitespace-nowrap",
        tone === "ok" && "border-ok/40 bg-ok/10 text-ok",
        tone === "warn" && "border-warn/40 bg-warn/10 text-warn",
        tone === "muted" && "border-border bg-surface-2 text-faint",
      )}
    >
      {children}
    </span>
  );
}

function PiCard({ info, delay }: { info: IntegrationInfo; delay: number }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const configure = useMutation({
    mutationFn: () => api.configureIntegration(info.id),
    onSuccess: (next) =>
      qc.setQueryData<IntegrationInfo[]>(INTEGRATIONS_KEY, (list) =>
        (list ?? []).map((i) => (i.id === next.id ? next : i)),
      ),
  });
  const name = info.id === "free-pi" ? "free-pi-cli" : "pi";
  const bin = info.id === "free-pi" ? "free-pi" : "pi";
  const badge = info.configured ? (
    <Badge tone="ok">
      <CheckCircle2 className="size-3" /> {t("integrations.configured")}
    </Badge>
  ) : info.detected ? (
    <Badge tone="warn">{t("integrations.detected")}</Badge>
  ) : (
    <Badge tone="muted">{t("integrations.notDetected")}</Badge>
  );
  return (
    <Card title={<><Terminal /> {name}</>} badge={badge} delay={delay}>
      <p>{t("integrations.piText", { name })}</p>
      <p className="mt-1 font-mono text-[0.76rem] text-faint">{info.configPath}</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <Button variant="accent" size="sm" onClick={() => configure.mutate()} disabled={configure.isPending}>
          <Wand2 /> {info.configured ? t("integrations.reconfigure") : t("integrations.autoConfigure")}
        </Button>
        {configure.isSuccess ? <span className="text-[0.8rem] text-ok">{t("integrations.done")}</span> : null}
        {configure.isError ? (
          <span role="alert" className="text-[0.8rem] text-danger">
            {toAppError(configure.error).message}
          </span>
        ) : null}
      </div>
      {info.configured ? <CopyBlock code={`${bin}\n# ${t("integrations.piThen")}`} /> : null}
    </Card>
  );
}

const ROVO_KEY = ["rovodev-status"] as const;

function RovoCard() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data: rovo } = useQuery({ queryKey: ROVO_KEY, queryFn: api.rovodevStatus });
  const [command, setCommand] = useState("confluo");
  const configure = useMutation({
    mutationFn: () => api.configureRovodevMcp(command.trim() || "confluo"),
    onSuccess: (next) => qc.setQueryData<RovoStatus>(ROVO_KEY, next),
  });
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
    <Card title={<><Terminal /> Rovo Dev</>} badge={badge} delay={160}>
      <p>{t("integrations.rovoText")}</p>
      {rovo ? (
        <div className="mt-2 space-y-2">
          <ul className="space-y-1 text-[0.8rem]">
            <li className="flex flex-wrap items-center gap-2">
              <span className={rovo.acliFound ? "text-ok" : "text-danger"}>
                {rovo.acliFound ? t("integrations.rovoAcliFound") : t("integrations.rovoAcliMissing")}
              </span>
              {rovo.acliPath ? <span className="font-mono text-[0.72rem] text-faint">{rovo.acliPath}</span> : null}
              {rovo.account ? <span className="font-mono text-[0.72rem] text-faint">{rovo.account}</span> : null}
            </li>
          </ul>
          {rovo.quotaIssue ? (
            <div role="alert" className="rounded border border-warn/40 bg-warn/10 px-2.5 py-2 text-[0.8rem] text-warn">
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
              <Button size="sm" variant="accent" onClick={() => configure.mutate()} disabled={configure.isPending}>
                <Wand2 /> {rovo.mcpConfigured ? t("integrations.reconfigure") : t("integrations.rovoMcpButton")}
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
    </Card>
  );
}

export function IntegrationsTab() {
  const { t } = useTranslation();
  const { data: status } = useServerStatus();
  const { data: models = [] } = useModels();
  const { data: integrations = [] } = useQuery({ queryKey: INTEGRATIONS_KEY, queryFn: api.listIntegrations });

  const base = status?.url ?? `http://127.0.0.1:${status?.port ?? 11500}/v1`;
  const key = status?.requireToken ? "<jeton-confluo>" : "confluo-local";
  const model = models[0]?.id ?? "ollama/llama3.2";

  const clawSession = `$env:OPENAI_BASE_URL = "${base}"\n$env:OPENAI_API_KEY = "${key}"\nclaw --model "openai/${model}"`;
  const clawPermanent = `setx OPENAI_BASE_URL "${base}"\nsetx OPENAI_API_KEY "${key}"`;
  const curl = `curl ${base}/chat/completions \`\n  -H "Authorization: Bearer ${key}" -H "Content-Type: application/json" \`\n  -d '{"model":"${model}","messages":[{"role":"user","content":"Bonjour"}]}'`;
  const sdk = `from openai import OpenAI\nclient = OpenAI(base_url="${base}", api_key="${key}")\nclient.chat.completions.create(model="${model}", messages=[{"role": "user", "content": "Bonjour"}])`;

  return (
    <div className="space-y-3 pb-4">
      <p className="text-[0.84rem] text-muted">{t("integrations.intro")}</p>

      {status && !status.running ? (
        <p role="alert" className="flex items-center gap-2 rounded border border-warn/40 bg-warn/10 px-3 py-1.5 text-[0.82rem] text-warn">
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
          {status?.requireToken ? <div className="mt-0.5 text-faint">{t("integrations.tokenHint")}</div> : null}
        </div>
      </div>

      {integrations.map((info, i) => (
        <PiCard key={info.id} info={info} delay={i * 40} />
      ))}

      <Card title={<><Terminal /> Claw Code</>} badge={<Badge tone="muted">{t("integrations.manual")}</Badge>} delay={80}>
        <p>{t("integrations.clawText")}</p>
        <CopyBlock label={t("integrations.session")} code={clawSession} />
        <CopyBlock label={t("integrations.permanent")} code={clawPermanent} />
        <p className="mt-2 text-[0.78rem] text-faint">{t("integrations.clawHint")}</p>
      </Card>

      <Card title={<><Terminal /> {t("integrations.genericTitle")}</>} delay={120}>
        <p>{t("integrations.genericText")}</p>
        <CopyBlock label="curl" code={curl} />
        <CopyBlock label="Python (openai)" code={sdk} />
      </Card>

      <RovoCard />
    </div>
  );
}
