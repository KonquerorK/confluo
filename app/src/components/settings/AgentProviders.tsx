/**
 * Fournisseurs d'agents du mode Code (ACP stdio ou enveloppe CLI) : liste des
 * agents enregistrés, test réel (commande, authentification, poignée de main
 * ACP), assistant d'ajout avec modèles de départ, import/export JSON et
 * secrets stockés dans le trousseau (`secret:<nom>` dans les variables).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Copy,
  Download,
  Play,
  Plus,
  Save,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, toAppError } from "@/lib/api";
import {
  AGENT_TEMPLATES,
  argsToLines,
  commandToLine,
  emptyAgentDraft,
  envToLines,
  lineToCommand,
  linesToArgs,
  linesToEnv,
} from "@/lib/agentCatalog";
import type { AgentDefinition, AgentTestResult, AgentView } from "@/lib/contract";
import { cn, copyText } from "@/lib/utils";
import { Button } from "../ui/button";
import { Field, Input, Select } from "../ui/input";

const AGENTS_KEY = ["agents"] as const;

function AgentTestArea({ result }: { result: AgentTestResult | null }) {
  if (!result) return null;
  return (
    <div
      role="status"
      className={cn(
        "mt-2 flex flex-col gap-1 rounded-[var(--radius)] border px-2.5 py-2 text-[0.78rem]",
        result.ok ? "border-ok/40 bg-ok/10" : "border-danger/40 bg-danger/10",
      )}
    >
      <div className={cn("flex items-center gap-1.5 font-medium", result.ok ? "text-ok" : "text-danger")}>
        {result.ok ? <CheckCircle2 className="size-3.5" /> : <AlertTriangle className="size-3.5" />}
        {result.summary}
      </div>
      {result.details.length ? (
        <ul className="list-disc pl-4 text-[0.74rem] text-muted">
          {result.details.map((d, i) => (
            <li key={i}>{d}</li>
          ))}
        </ul>
      ) : null}
      {result.raw ? (
        <pre className="max-h-32 overflow-auto rounded bg-bg/60 px-2 py-1 font-mono text-[0.7rem] whitespace-pre-wrap text-muted">
          {result.raw}
        </pre>
      ) : null}
    </div>
  );
}

function SecretForm({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [status, setStatus] = useState<"idle" | "saved" | "error">("idle");
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(name.trim())) {
      setStatus("error");
      setError(t("agents.secret.invalidName"));
      return;
    }
    try {
      await api.agentSetSecret(agentId, name.trim(), value.trim() || null);
      setStatus("saved");
      setError(null);
      setName("");
      setValue("");
    } catch (e) {
      setStatus("error");
      setError(toAppError(e).message);
    }
  };

  return (
    <details className="mt-2 rounded-[var(--radius)] border border-border bg-bg/40 px-2.5 py-2 text-[0.78rem]">
      <summary className="cursor-pointer text-muted select-none hover:text-fg">
        {t("agents.secret.title")}
      </summary>
      <p className="mt-1.5 text-[0.72rem] text-faint">{t("agents.secret.hint")}</p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Input
          aria-label={t("agents.secret.name")}
          placeholder={t("agents.secret.name")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="h-7 w-36 font-mono text-[0.76rem]"
          spellCheck={false}
        />
        <Input
          aria-label={t("agents.secret.value")}
          placeholder={t("agents.secret.value")}
          type="password"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="h-7 min-w-0 flex-1 font-mono text-[0.76rem]"
          autoComplete="off"
        />
        <Button size="sm" variant="outline" onClick={() => void save()}>
          <Save /> {t("agents.secret.save")}
        </Button>
      </div>
      {status === "saved" ? <p className="mt-1 text-[0.72rem] text-ok">{t("agents.secret.saved")}</p> : null}
      {status === "error" && error ? (
        <p role="alert" className="mt-1 text-[0.72rem] text-danger">
          {error}
        </p>
      ) : null}
    </details>
  );
}

function AgentCard({ agent }: { agent: AgentView }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [result, setResult] = useState<AgentTestResult | null>(null);
  const [busy, setBusy] = useState<"test" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const test = async () => {
    setBusy("test");
    setError(null);
    try {
      setResult(await api.agentsTest(agent));
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy("delete");
    setError(null);
    try {
      await api.agentsDelete(agent.id);
      await qc.invalidateQueries({ queryKey: AGENTS_KEY });
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(null);
    }
  };

  const exportJson = async () => {
    try {
      const json = await api.agentsExport(agent.id);
      const ok = await copyText(json);
      if (ok) {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }
    } catch (e) {
      setError(toAppError(e).message);
    }
  };

  return (
    <div className="cf-enter flex flex-col rounded-[var(--radius)] border border-border bg-surface/60 px-3 py-2.5 text-[0.82rem]">
      <div className="flex flex-wrap items-center gap-2">
        <Bot className="size-4 shrink-0 text-accent-text" />
        <span className="font-medium text-fg">{agent.label}</span>
        <span className="rounded-full bg-surface-2 px-1.5 py-0.5 text-[0.66rem] font-medium text-muted uppercase">
          {agent.kind === "acp" ? "ACP" : "CLI"}
        </span>
        <span
          className={cn(
            "rounded-full px-1.5 py-0.5 text-[0.66rem] font-medium",
            agent.installed ? "bg-ok/15 text-ok" : "bg-warn/15 text-warn",
          )}
        >
          {agent.installed ? t("agents.installed") : t("agents.notInstalled")}
        </span>
        <span className="ml-auto font-mono text-[0.68rem] text-faint">{agent.id}</span>
      </div>
      {agent.description ? <p className="mt-1 text-[0.78rem] text-muted">{agent.description}</p> : null}
      <p className="mt-1 truncate font-mono text-[0.72rem] text-faint" title={`${agent.command} ${agent.args.join(" ")}`}>
        {agent.command} {agent.args.join(" ")}
      </p>
      {agent.loginCommand ? (
        <p className="mt-1 text-[0.72rem] text-muted">
          {t("agents.loginHint")} <code className="font-mono text-fg">{agent.loginCommand}</code>
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="outline" onClick={() => void test()} disabled={busy !== null}>
          <Play /> {busy === "test" ? t("agents.testing") : t("agents.test")}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void exportJson()}>
          {copied ? <Copy className="text-ok" /> : <Download />} {copied ? t("agents.copied") : t("agents.export")}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void remove()} disabled={busy !== null}>
          <Trash2 /> {t("common.delete")}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="mt-1.5 text-[0.76rem] text-danger">
          {error}
        </p>
      ) : null}
      <AgentTestArea result={result} />
      {agent.env && Object.keys(agent.env).length > 0 ? (
        <p className="mt-1.5 text-[0.7rem] text-faint">
          {t("agents.envSummary", { count: Object.keys(agent.env).length })}
        </p>
      ) : null}
      <SecretForm agentId={agent.id} />
    </div>
  );
}

function AgentWizard({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<AgentDefinition>(emptyAgentDraft);
  const [argsText, setArgsText] = useState("");
  const [envText, setEnvText] = useState("");
  const [checkText, setCheckText] = useState("");
  const [loginText, setLoginText] = useState("");
  const [importText, setImportText] = useState("");
  const [result, setResult] = useState<AgentTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"test" | "save" | "import" | null>(null);
  const [showImport, setShowImport] = useState(false);

  const build = (): AgentDefinition => ({
    ...draft,
    args: linesToArgs(argsText),
    env: linesToEnv(envText),
    auth:
      checkText.trim() || loginText.trim()
        ? { check: lineToCommand(checkText), login: lineToCommand(loginText) }
        : null,
    timeoutSecs: draft.timeoutSecs ?? null,
  });

  const applyTemplate = (def: AgentDefinition) => {
    setDraft({ ...def });
    setArgsText(argsToLines(def.args));
    setEnvText(envToLines(def.env));
    setCheckText(commandToLine(def.auth?.check ?? []));
    setLoginText(commandToLine(def.auth?.login ?? []));
    setResult(null);
    setError(null);
  };

  const test = async () => {
    setBusy("test");
    setError(null);
    try {
      setResult(await api.agentsTest(build()));
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy("save");
    setError(null);
    try {
      await api.agentsSave(build());
      await qc.invalidateQueries({ queryKey: AGENTS_KEY });
      onClose();
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(null);
    }
  };

  const doImport = async () => {
    setBusy("import");
    setError(null);
    try {
      await api.agentsImport(importText);
      await qc.invalidateQueries({ queryKey: AGENTS_KEY });
      setShowImport(false);
      setImportText("");
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="cf-enter mt-3 flex flex-col gap-3 rounded-[var(--radius)] border border-border bg-surface/60 p-3 text-[0.84rem]">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 font-medium text-fg">
          <Plus className="size-3.5 text-accent-text" /> {t("agents.wizard.title")}
        </h3>
        <Button size="icon-sm" variant="ghost" aria-label={t("common.close")} onClick={onClose}>
          <X />
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[0.76rem] text-muted">{t("agents.wizard.templates")}</span>
        {AGENT_TEMPLATES.map((tpl) => (
          <Button key={tpl.id} size="sm" variant="ghost" onClick={() => applyTemplate(tpl.def)}>
            {t(tpl.labelKey)}
          </Button>
        ))}
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          onClick={() => setShowImport((v) => !v)}
        >
          <Upload /> {t("agents.import")}
        </Button>
      </div>

      {showImport ? (
        <div className="flex flex-col gap-2 rounded-[var(--radius)] border border-border bg-bg/40 p-2.5">
          <p className="text-[0.76rem] text-muted">{t("agents.importHint")}</p>
          <textarea
            aria-label={t("agents.import")}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            rows={4}
            spellCheck={false}
            className="w-full rounded-[var(--radius)] border border-border bg-bg px-2 py-1.5 font-mono text-[0.76rem] focus:border-accent focus:outline-none"
            placeholder='{"id":"rovodev","kind":"acp",…}'
          />
          <div className="flex justify-end">
            <Button size="sm" variant="accent" disabled={!importText.trim() || busy !== null} onClick={() => void doImport()}>
              {t("agents.wizard.importAction")}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
        <Field label={t("agents.fields.kind")} stacked>
          <Select
            aria-label={t("agents.fields.kind")}
            value={draft.kind}
            onChange={(e) => setDraft({ ...draft, kind: e.target.value as AgentDefinition["kind"] })}
          >
            <option value="acp">{t("agents.fields.kindAcp")}</option>
            <option value="cli">{t("agents.fields.kindCli")}</option>
          </Select>
        </Field>
        <Field label={t("agents.fields.id")} hint={t("agents.fields.idHint")} stacked>
          <Input
            aria-label={t("agents.fields.id")}
            value={draft.id}
            onChange={(e) => setDraft({ ...draft, id: e.target.value })}
            placeholder="rovodev"
            className="font-mono"
            spellCheck={false}
          />
        </Field>
        <Field label={t("agents.fields.label")} stacked>
          <Input
            aria-label={t("agents.fields.label")}
            value={draft.label}
            onChange={(e) => setDraft({ ...draft, label: e.target.value })}
            placeholder="Rovo Dev"
          />
        </Field>
        <Field label={t("agents.fields.command")} hint={t("agents.fields.commandHint")} stacked>
          <Input
            aria-label={t("agents.fields.command")}
            value={draft.command}
            onChange={(e) => setDraft({ ...draft, command: e.target.value })}
            placeholder="acli"
            className="font-mono"
            spellCheck={false}
          />
        </Field>
      </div>

      <Field label={t("agents.fields.description")} stacked>
        <Input
          aria-label={t("agents.fields.description")}
          value={draft.description}
          onChange={(e) => setDraft({ ...draft, description: e.target.value })}
        />
      </Field>

      <Field
        label={t("agents.fields.args")}
        hint={draft.kind === "cli" ? t("agents.fields.argsHintCli") : t("agents.fields.argsHintAcp")}
        stacked
      >
        <textarea
          aria-label={t("agents.fields.args")}
          value={argsText}
          onChange={(e) => setArgsText(e.target.value)}
          rows={3}
          spellCheck={false}
          placeholder={"rovodev\nacp"}
          className="w-full rounded-[var(--radius)] border border-border bg-bg px-2.5 py-1.5 font-mono text-[0.8rem] focus:border-accent focus:outline-none"
        />
      </Field>

      <Field label={t("agents.fields.env")} hint={t("agents.fields.envHint")} stacked>
        <textarea
          aria-label={t("agents.fields.env")}
          value={envText}
          onChange={(e) => setEnvText(e.target.value)}
          rows={2}
          spellCheck={false}
          placeholder={"CLE_API=secret:token"}
          className="w-full rounded-[var(--radius)] border border-border bg-bg px-2.5 py-1.5 font-mono text-[0.8rem] focus:border-accent focus:outline-none"
        />
      </Field>

      {draft.kind === "cli" ? (
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          <Field label={t("agents.fields.output")} hint={t("agents.fields.outputHint")} stacked>
            <Select
              aria-label={t("agents.fields.output")}
              value={draft.output}
              onChange={(e) => setDraft({ ...draft, output: e.target.value as AgentDefinition["output"] })}
            >
              <option value="text">{t("agents.fields.outputText")}</option>
              <option value="ndjson">{t("agents.fields.outputNdjson")}</option>
            </Select>
          </Field>
          <Field label={t("agents.fields.timeout")} hint={t("agents.fields.timeoutHint")} stacked>
            <Input
              aria-label={t("agents.fields.timeout")}
              type="number"
              min={1}
              max={3600}
              value={draft.timeoutSecs ?? ""}
              onChange={(e) =>
                setDraft({ ...draft, timeoutSecs: e.target.value ? Number(e.target.value) : null })
              }
              placeholder="300"
            />
          </Field>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
        <Field label={t("agents.fields.authCheck")} hint={t("agents.fields.authHint")} stacked>
          <Input
            aria-label={t("agents.fields.authCheck")}
            value={checkText}
            onChange={(e) => setCheckText(e.target.value)}
            placeholder="acli rovodev auth status"
            className="font-mono text-[0.8rem]"
            spellCheck={false}
          />
        </Field>
        <Field label={t("agents.fields.authLogin")} stacked>
          <Input
            aria-label={t("agents.fields.authLogin")}
            value={loginText}
            onChange={(e) => setLoginText(e.target.value)}
            placeholder="acli rovodev auth login"
            className="font-mono text-[0.8rem]"
            spellCheck={false}
          />
        </Field>
      </div>

      {error ? (
        <p role="alert" className="rounded border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-[0.78rem] text-danger">
          {error}
        </p>
      ) : null}
      <AgentTestArea result={result} />

      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="outline" size="sm" onClick={() => void test()} disabled={busy !== null}>
          <Play /> {busy === "test" ? t("agents.testing") : t("agents.test")}
        </Button>
        <Button variant="accent" size="sm" onClick={() => void save()} disabled={busy !== null}>
          <Save /> {t("agents.wizard.save")}
        </Button>
      </div>
    </div>
  );
}

export function AgentProviders() {
  const { t } = useTranslation();
  const [adding, setAdding] = useState(false);
  const agents = useQuery({ queryKey: AGENTS_KEY, queryFn: api.agentsList });

  return (
    <section className="mt-5 flex flex-col gap-3" aria-label={t("agents.title")} data-agents-section>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-1.5 text-[0.95rem] font-semibold text-fg">
            <Bot className="size-4 text-accent-text" /> {t("agents.title")}
          </h2>
          <p className="mt-0.5 text-[0.8rem] text-muted">{t("agents.subtitle")}</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => setAdding((v) => !v)} aria-expanded={adding}>
          {adding ? <X /> : <Plus />} {adding ? t("common.close") : t("agents.add")}
        </Button>
      </div>

      {adding ? <AgentWizard onClose={() => setAdding(false)} /> : null}

      {(agents.data ?? []).length === 0 ? (
        <p className="rounded-[var(--radius)] border border-dashed border-border px-3 py-4 text-[0.82rem] text-muted">
          {t("agents.empty")}
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 xl:grid-cols-2">
          {(agents.data ?? []).map((agent) => (
            <AgentCard key={agent.id} agent={agent} />
          ))}
        </div>
      )}
    </section>
  );
}
