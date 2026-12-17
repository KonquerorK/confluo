/**
 * Serveurs MCP : menu en trois sections (installés, catalogue, ajout manuel),
 * explication et assistant pas à pas, exemple prêt à l'emploi, et pour chaque
 * serveur : état de connexion, outils découverts, test et erreurs.
 * Les outils des serveurs connectés sont utilisables par l'agent du mode Code.
 */
import {
  Check,
  ChevronRight,
  Copy,
  FlaskConical,
  Loader2,
  PackagePlus,
  Plug,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, toAppError } from "@/lib/api";
import type { McpKind, McpServerConfig, McpServerView } from "@/lib/contract";
import { MCP_CATALOG, catalogConfig, type McpCatalogEntry } from "@/lib/mcpCatalog";
import { cn, copyText } from "@/lib/utils";
import { Button } from "../ui/button";
import { Field, Input, Select } from "../ui/input";

/** Une ligne = un argument. */
export function parseArgs(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/** Lignes `CLE=valeur`. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i <= 0) continue;
    const key = line.slice(0, i).trim();
    if (key) out[key] = line.slice(i + 1).trim();
  }
  return out;
}

/** Lignes `Nom: valeur`. */
export function parseHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const key = line.slice(0, i).trim();
    if (key) out[key] = line.slice(i + 1).trim();
  }
  return out;
}

const DEFAULT_CONFIG = JSON.stringify(
  { mcpServers: { confluo: { command: "confluo", args: ["mcp"] } } },
  null,
  2,
);

const EXAMPLE = {
  name: "fichiers",
  command: "npx",
  args: "-y\n@modelcontextprotocol/server-filesystem\nC:\\Users\\Public\\Documents",
  env: "",
};

type Tab = "installed" | "catalog" | "manual";
type TestState = { running: boolean; ok?: boolean; message?: string };

const CATEGORIES: { id: McpCatalogEntry["category"]; keys: string }[] = [
  { id: "files", keys: "files" },
  { id: "web", keys: "web" },
  { id: "memory", keys: "memory" },
  { id: "data", keys: "data" },
  { id: "code", keys: "code" },
];

export function McpTab() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>("installed");
  const [servers, setServers] = useState<McpServerView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [openTools, setOpenTools] = useState<Record<string, boolean>>({});

  const [name, setName] = useState("");
  const [kind, setKind] = useState<McpKind>("stdio");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState("");
  const [url, setUrl] = useState("");
  const [headers, setHeaders] = useState("");
  const [importText, setImportText] = useState("");
  const [copied, setCopied] = useState(false);
  const [catalogValues, setCatalogValues] = useState<Record<string, string>>({});

  const load = useCallback(async (how: "list" | "refresh" = "list") => {
    setError(null);
    setBusy(true);
    try {
      setServers(how === "refresh" ? await api.mcpRefresh() : await api.mcpListServers());
    } catch (e) {
      setError(toAppError(e).message);
      setServers([]);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setError(null);
    setNotice(null);
    const config: McpServerConfig =
      kind === "stdio"
        ? {
            name: name.trim(),
            type: "stdio",
            command: command.trim(),
            args: parseArgs(args),
            env: parseEnv(env),
            enabled: true,
          }
        : {
            name: name.trim(),
            type: "http",
            url: url.trim(),
            headers: parseHeaders(headers),
            enabled: true,
          };
    setBusy(true);
    try {
      setServers(await api.mcpSaveServer(config));
      setNotice(t("mcp.saved", { name: config.name }));
      setName("");
      setCommand("");
      setArgs("");
      setEnv("");
      setUrl("");
      setHeaders("");
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (serverName: string) => {
    if (!window.confirm(t("mcp.deleteConfirm", { name: serverName }))) return;
    setError(null);
    setBusy(true);
    try {
      setServers(await api.mcpDeleteServer(serverName));
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const importConfig = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const list = await api.mcpImportConfig(importText);
      setServers(list);
      setNotice(t("mcp.imported"));
      setImportText("");
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(false);
    }
  };

  /** Teste un serveur : reconnexion puis rapport état + nombre d'outils. */
  const testServer = async (serverName: string) => {
    setTests((s) => ({ ...s, [serverName]: { running: true } }));
    try {
      const list = await api.mcpRefresh();
      setServers(list);
      const view = list.find((s) => s.name === serverName);
      if (!view) {
        setTests((s) => ({ ...s, [serverName]: { running: false, ok: false, message: t("mcp.testMissing") } }));
        return;
      }
      if (view.connected && !view.error) {
        setTests((s) => ({
          ...s,
          [serverName]: {
            running: false,
            ok: true,
            message: t("mcp.testOk", { count: view.tools.length }),
          },
        }));
      } else {
        setTests((s) => ({
          ...s,
          [serverName]: {
            running: false,
            ok: false,
            message: view.error ?? t("mcp.disconnected"),
          },
        }));
      }
    } catch (e) {
      setTests((s) => ({ ...s, [serverName]: { running: false, ok: false, message: toAppError(e).message } }));
    }
  };

  const installFromCatalog = async (entry: McpCatalogEntry) => {
    setError(null);
    setNotice(null);
    const values: Record<string, string> = {};
    for (const f of entry.fields) {
      const v = (catalogValues[`${entry.id}:${f.token}`] ?? "").trim();
      if (f.required && !v) {
        setError(t("mcp.catalog.missing", { field: t(f.labelKey) }));
        return;
      }
      values[f.token] = v;
    }
    setBusy(true);
    try {
      const cfg = catalogConfig(entry, values);
      const list = await api.mcpSaveServer(cfg);
      setServers(list);
      setNotice(t("mcp.catalog.installed", { name: entry.id }));
      setTab("installed");
      await testServer(entry.id);
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const fillExample = () => {
    setName(EXAMPLE.name);
    setKind("stdio");
    setCommand(EXAMPLE.command);
    setArgs(EXAMPLE.args);
    setEnv(EXAMPLE.env);
    setNotice(t("mcp.example.filled"));
    setTab("manual");
  };

  const canSave =
    name.trim().length > 0 && (kind === "stdio" ? command.trim().length > 0 : url.trim().length > 0);

  const tabs: { id: Tab; label: string }[] = [
    { id: "installed", label: servers ? `${t("mcp.tabs.installed")} (${servers.length})` : t("mcp.tabs.installed") },
    { id: "catalog", label: t("mcp.tabs.catalog") },
    { id: "manual", label: t("mcp.tabs.manual") },
  ];

  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-[70ch] text-[0.84rem] leading-relaxed text-muted">{t("mcp.intro")}</p>

      <div
        role="tablist"
        aria-label={t("mcp.title")}
        className="flex flex-wrap gap-1 rounded-[var(--radius)] border border-border bg-bg p-1"
      >
        {tabs.map((x) => (
          <button
            key={x.id}
            type="button"
            role="tab"
            aria-selected={tab === x.id}
            onClick={() => setTab(x.id)}
            className={cn(
              "cf-press rounded px-2.5 py-1 text-[0.82rem] transition-colors",
              tab === x.id ? "bg-surface-2 text-fg shadow-sm" : "text-muted hover:text-fg",
            )}
          >
            {x.label}
          </button>
        ))}
      </div>

      {error ? (
        <p
          role="alert"
          className="rounded border border-danger/40 bg-danger/10 px-3 py-1.5 text-[0.82rem] text-danger"
        >
          {error}
        </p>
      ) : null}
      {notice ? <p className="text-[0.82rem] text-ok">{notice}</p> : null}

      {tab === "installed" ? (
        <section className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-[0.9rem] font-semibold">
              <Plug className="size-4 text-accent-text" /> {t("mcp.tabs.installed")}
            </h3>
            <Button variant="ghost" size="sm" onClick={() => void load("refresh")} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />} {t("mcp.refresh")}
            </Button>
          </div>

          {servers === null ? (
            <p className="flex items-center gap-2 text-[0.85rem] text-muted">
              <Loader2 className="size-3.5 animate-spin" /> {t("common.loading")}
            </p>
          ) : servers.length === 0 ? (
            <div className="flex flex-col items-start gap-2 rounded-[var(--radius)] border border-dashed border-border px-3 py-4">
              <p className="text-[0.85rem] text-muted">{t("mcp.none")}</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="accent" onClick={() => setTab("catalog")}>
                  <PackagePlus /> {t("mcp.tabs.catalog")}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setTab("manual")}>
                  {t("mcp.tabs.manual")}
                </Button>
              </div>
            </div>
          ) : (
            <ul className="flex flex-col gap-2">
              {servers.map((s) => {
                const test = tests[s.name];
                const toolsOpen = openTools[s.name] ?? false;
                return (
                  <li key={s.name} className="rounded-[var(--radius)] border border-border bg-surface px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          s.connected ? "bg-ok" : s.error ? "bg-danger" : "bg-faint",
                        )}
                        title={s.connected ? t("mcp.connected") : (s.error ?? t("mcp.disconnected"))}
                      />
                      <span className="font-medium text-[0.9rem]">{s.name}</span>
                      <span className="rounded bg-surface-2 px-1.5 py-px font-mono text-[0.7rem] text-faint uppercase">
                        {s.type}
                      </span>
                      <span
                        className={cn(
                          "shrink-0 text-[0.74rem]",
                          s.connected ? "text-ok" : s.error ? "text-danger" : "text-faint",
                        )}
                      >
                        {s.connected ? t("mcp.connected") : s.error ? t("mcp.stateError") : t("mcp.disconnected")}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono text-[0.72rem] text-faint">
                        {s.type === "stdio" ? [s.command, ...s.args].filter(Boolean).join(" ") : s.url}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={test?.running === true}
                        onClick={() => void testServer(s.name)}
                      >
                        {test?.running ? <Loader2 className="animate-spin" /> : <FlaskConical />} {t("mcp.test")}
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        onClick={() => void remove(s.name)}
                        aria-label={t("common.delete")}
                      >
                        <Trash2 />
                      </Button>
                    </div>

                    {s.error ? (
                      <p className="mt-1.5 rounded border border-danger/40 bg-danger/10 px-2 py-1 text-[0.78rem] text-danger">
                        <span className="font-medium">{t("mcp.lastError")} :</span> {s.error}
                      </p>
                    ) : null}
                    {test && !test.running && test.message ? (
                      <p className={cn("mt-1.5 text-[0.78rem]", test.ok ? "text-ok" : "text-danger")}>
                        {test.ok ? "✓ " : "✗ "}
                        {test.message}
                      </p>
                    ) : null}

                    <div className="mt-1.5 flex items-center gap-2">
                      <button
                        type="button"
                        aria-expanded={toolsOpen}
                        onClick={() => setOpenTools((o) => ({ ...o, [s.name]: !toolsOpen }))}
                        className="cf-press flex items-center gap-1 rounded text-[0.78rem] text-muted transition-colors hover:text-fg"
                      >
                        <ChevronRight className={cn("size-3.5 transition-transform", toolsOpen && "rotate-90")} />
                        {t("mcp.toolCount", { count: s.tools.length })}
                        {s.tools.length ? ` · ${toolsOpen ? t("mcp.hideTools") : t("mcp.showTools")}` : null}
                      </button>
                    </div>
                    {toolsOpen ? (
                      s.tools.length ? (
                        <ul className="mt-1.5 flex flex-col gap-1">
                          {s.tools.map((tool) => (
                            <li
                              key={tool.name}
                              className="rounded-[var(--radius)] border border-border bg-bg/40 px-2.5 py-1.5 text-[0.78rem]"
                            >
                              <span className="font-mono text-accent-text">{tool.name}</span>
                              {tool.description ? (
                                <span className="ml-2 text-muted">{tool.description}</span>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1.5 text-[0.78rem] text-faint">{t("mcp.noTools")}</p>
                      )
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      {tab === "catalog" ? (
        <section className="flex flex-col gap-3">
          <div>
            <h3 className="flex items-center gap-1.5 text-[0.9rem] font-semibold">
              <PackagePlus className="size-4 text-accent-text" /> {t("mcp.catalog.title")}
            </h3>
            <p className="mt-1 max-w-[65ch] text-[0.82rem] leading-relaxed text-muted">
              {t("mcp.catalog.intro")}
            </p>
          </div>

          <div className="flex flex-col gap-3">
            {CATEGORIES.map((cat) => {
              const entries = MCP_CATALOG.filter((e) => e.category === cat.id);
              if (!entries.length) return null;
              return (
                <div key={cat.id} className="flex flex-col gap-2">
                  <h4 className="text-[0.72rem] font-semibold tracking-wider text-faint uppercase">
                    {t(`mcp.catalog.categories.${cat.keys}`)}
                  </h4>
                  <ul className="flex flex-col gap-2">
                    {entries.map((entry) => {
                      const installed = servers?.some((s) => s.name === entry.id) ?? false;
                      return (
                        <li key={entry.id} className="rounded-[var(--radius)] border border-border bg-surface px-3 py-2.5">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[0.88rem] font-medium">{entry.name}</span>
                                <span className="rounded bg-surface-2 px-1.5 py-px font-mono text-[0.68rem] text-faint uppercase">
                                  {entry.kind}
                                </span>
                                {installed ? (
                                  <span className="rounded-full bg-ok/15 px-2 py-px text-[0.68rem] text-ok">
                                    {t("mcp.catalog.alreadyInstalled")}
                                  </span>
                                ) : null}
                              </div>
                              <p className="mt-0.5 text-[0.8rem] text-muted">
                                {t(`mcp.catalog.items.${entry.id}.desc`)}
                              </p>
                              <p className="mt-1 truncate font-mono text-[0.72rem] text-faint" title={entry.commandLine}>
                                {entry.commandLine}
                              </p>
                              <p className="mt-0.5 truncate text-[0.7rem] text-faint" title={entry.docs}>
                                {entry.docs}
                              </p>
                            </div>
                            <Button
                              size="sm"
                              variant="accent"
                              disabled={busy}
                              onClick={() => void installFromCatalog(entry)}
                            >
                              {installed ? <RefreshCw /> : <PackagePlus />} {t("mcp.catalog.install")}
                            </Button>
                          </div>
                          {entry.fields.length ? (
                            <div className="mt-2 flex flex-col gap-1.5">
                              {entry.fields.map((f) => (
                                <Field key={f.token} label={t(f.labelKey)} htmlFor={`cat-${entry.id}-${f.token}`}>
                                  <Input
                                    id={`cat-${entry.id}-${f.token}`}
                                    type={f.secret ? "password" : "text"}
                                    value={catalogValues[`${entry.id}:${f.token}`] ?? ""}
                                    onChange={(e) =>
                                      setCatalogValues((v) => ({
                                        ...v,
                                        [`${entry.id}:${f.token}`]: e.target.value,
                                      }))
                                    }
                                    placeholder={f.placeholder}
                                    className="font-mono"
                                    spellCheck={false}
                                    autoComplete="off"
                                  />
                                </Field>
                              ))}
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {tab === "manual" ? (
        <section className="flex flex-col gap-4">
          <div className="rounded-[var(--radius)] border border-border bg-surface-2 p-3">
            <h3 className="mb-1.5 text-[0.88rem] font-semibold">{t("mcp.guide.title")}</h3>
            <ol className="ml-4 flex list-decimal flex-col gap-1 text-[0.82rem] leading-relaxed text-muted">
              <li>{t("mcp.guide.step1")}</li>
              <li>{t("mcp.guide.step2")}</li>
              <li>{t("mcp.guide.step3")}</li>
              <li>{t("mcp.guide.step4")}</li>
              <li>{t("mcp.guide.step5")}</li>
            </ol>
          </div>

          <div className="rounded-[var(--radius)] border border-border p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-[0.88rem] font-semibold">{t("mcp.example.title")}</h3>
                <p className="mt-1 max-w-[60ch] text-[0.8rem] text-muted">{t("mcp.example.hint")}</p>
              </div>
              <Button size="sm" variant="outline" onClick={fillExample}>
                {t("mcp.example.fill")}
              </Button>
            </div>
            <pre className="mt-2 overflow-x-auto rounded border border-border bg-[var(--code-bg)] px-2.5 py-2 font-mono text-[0.76rem]">
              {`nom      : ${EXAMPLE.name}\ntransport: stdio\ncommande : ${EXAMPLE.command}\narguments:\n${EXAMPLE.args
                .split("\n")
                .map((l) => `  ${l}`)
                .join("\n")}`}
            </pre>
          </div>

          <div className="rounded-[var(--radius)] border border-border p-3">
            <h3 className="mb-1 flex items-center gap-1.5 text-[0.88rem] font-semibold">
              <Plug className="size-3.5 text-accent-text" /> {t("mcp.addTitle")}
            </h3>
            <Field label={t("mcp.name")} htmlFor="mcp-name">
              <Input
                id="mcp-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="ghidra"
                className="w-48 font-mono"
                maxLength={32}
                spellCheck={false}
              />
            </Field>
            <Field label={t("mcp.type")} htmlFor="mcp-type">
              <Select id="mcp-type" value={kind} onChange={(e) => setKind(e.target.value as McpKind)}>
                <option value="stdio">stdio ({t("mcp.localProcess")})</option>
                <option value="http">HTTP (streamable)</option>
              </Select>
            </Field>
            {kind === "stdio" ? (
              <>
                <Field label={t("mcp.command")} hint={t("mcp.commandHint")} htmlFor="mcp-cmd" stacked>
                  <Input
                    id="mcp-cmd"
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="npx"
                    className="font-mono"
                    spellCheck={false}
                  />
                </Field>
                <Field label={t("mcp.args")} hint={t("mcp.argsHint")} htmlFor="mcp-args" stacked>
                  <textarea
                    id="mcp-args"
                    value={args}
                    onChange={(e) => setArgs(e.target.value)}
                    rows={2}
                    placeholder={"-y\nghidra-mcp"}
                    spellCheck={false}
                    className="w-full rounded-[var(--radius)] border border-border bg-bg px-2.5 py-1.5 font-mono text-[0.82rem] outline-none focus:border-accent"
                  />
                </Field>
                <Field label={t("mcp.env")} hint={t("mcp.envHint")} htmlFor="mcp-env" stacked>
                  <textarea
                    id="mcp-env"
                    value={env}
                    onChange={(e) => setEnv(e.target.value)}
                    rows={2}
                    placeholder="GHIDRA_HOME=C:\\ghidra"
                    spellCheck={false}
                    className="w-full rounded-[var(--radius)] border border-border bg-bg px-2.5 py-1.5 font-mono text-[0.82rem] outline-none focus:border-accent"
                  />
                </Field>
              </>
            ) : (
              <>
                <Field label={t("mcp.url")} htmlFor="mcp-url" stacked>
                  <Input
                    id="mcp-url"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="http://127.0.0.1:8000/mcp"
                    className="font-mono"
                    spellCheck={false}
                  />
                </Field>
                <Field label={t("mcp.headers")} hint={t("mcp.headersHint")} htmlFor="mcp-headers" stacked>
                  <textarea
                    id="mcp-headers"
                    value={headers}
                    onChange={(e) => setHeaders(e.target.value)}
                    rows={2}
                    placeholder="Authorization: Bearer …"
                    spellCheck={false}
                    className="w-full rounded-[var(--radius)] border border-border bg-bg px-2.5 py-1.5 font-mono text-[0.82rem] outline-none focus:border-accent"
                  />
                </Field>
              </>
            )}
            <div className="flex justify-end py-2">
              <Button variant="accent" disabled={!canSave || busy} onClick={() => void save()}>
                {busy ? <Loader2 className="animate-spin" /> : null}
                {t("mcp.save")}
              </Button>
            </div>
          </div>

          <div className="rounded-[var(--radius)] border border-border p-3">
            <h3 className="mb-1 text-[0.86rem] font-semibold">{t("mcp.importTitle")}</h3>
            <p className="mb-2 text-[0.78rem] text-muted">{t("mcp.importHint")}</p>
            <textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              rows={5}
              placeholder={DEFAULT_CONFIG}
              aria-label={t("mcp.importTitle")}
              spellCheck={false}
              className="w-full rounded-[var(--radius)] border border-border bg-bg px-2.5 py-1.5 font-mono text-[0.78rem] outline-none focus:border-accent"
            />
            <div className="flex justify-end py-2">
              <Button variant="ghost" disabled={!importText.trim() || busy} onClick={() => void importConfig()}>
                {t("mcp.importButton")}
              </Button>
            </div>
          </div>

          <div className="rounded-[var(--radius)] border border-border bg-surface-2 p-3">
            <h3 className="mb-1 text-[0.86rem] font-semibold">{t("mcp.exposeTitle")}</h3>
            <p className="mb-2 text-[0.8rem] text-muted">{t("mcp.exposeHint")}</p>
            <pre className="overflow-x-auto rounded border border-border bg-[var(--code-bg)] px-2.5 py-2 font-mono text-[0.76rem]">
              {DEFAULT_CONFIG}
            </pre>
            <div className="mt-2 flex justify-end">
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void copyText(DEFAULT_CONFIG).then((ok) => {
                    if (!ok) return;
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1200);
                  })
                }
              >
                {copied ? <Check /> : <Copy />} {copied ? t("common.copied") : t("common.copy")}
              </Button>
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}
