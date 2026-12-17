/**
 * Serveurs MCP : ajout manuel (stdio ou HTTP), import du format
 * `claude_desktop_config.json`, état de connexion et outils découverts.
 * Les outils des serveurs connectés sont utilisables par l'agent du mode Code.
 */
import { Check, Copy, Loader2, Plug, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, toAppError } from "@/lib/api";
import type { McpKind, McpServerConfig, McpServerView } from "@/lib/contract";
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

export function McpTab() {
  const { t } = useTranslation();
  const [servers, setServers] = useState<McpServerView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState("");
  const [kind, setKind] = useState<McpKind>("stdio");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState("");
  const [url, setUrl] = useState("");
  const [headers, setHeaders] = useState("");
  const [importText, setImportText] = useState("");
  const [copied, setCopied] = useState(false);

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
        ? { name: name.trim(), type: "stdio", command: command.trim(), args: parseArgs(args), env: parseEnv(env), enabled: true }
        : { name: name.trim(), type: "http", url: url.trim(), headers: parseHeaders(headers), enabled: true };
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

  const canSave = name.trim().length > 0 && (kind === "stdio" ? command.trim().length > 0 : url.trim().length > 0);

  return (
    <div className="flex flex-col gap-5">
      <p className="text-[0.84rem] text-muted">{t("mcp.intro")}</p>

      <div className="flex items-center gap-2">
        <Button variant="ghost" onClick={() => void load("refresh")} disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />} {t("mcp.refresh")}
        </Button>
      </div>

      {error ? (
        <p role="alert" className="rounded border border-danger/40 bg-danger/10 px-3 py-1.5 text-[0.82rem] text-danger">
          {error}
        </p>
      ) : null}
      {notice ? <p className="text-[0.82rem] text-ok">{notice}</p> : null}

      <section className="flex flex-col gap-2">
        {servers === null ? (
          <p className="flex items-center gap-2 text-[0.85rem] text-muted">
            <Loader2 className="size-3.5 animate-spin" /> {t("common.loading")}
          </p>
        ) : servers.length === 0 ? (
          <p className="rounded-[var(--radius)] border border-border px-3 py-3 text-[0.85rem] text-muted">
            {t("mcp.none")}
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-[var(--radius)] border border-border">
            {servers.map((s) => (
              <li key={s.name} className="px-3 py-2.5">
                <div className="flex items-center gap-2.5">
                  <span
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      s.connected ? "bg-ok" : s.error ? "bg-danger" : "bg-faint",
                    )}
                    title={s.connected ? t("mcp.connected") : s.error ?? t("mcp.disconnected")}
                  />
                  <span className="font-medium text-[0.9rem]">{s.name}</span>
                  <span className="rounded bg-surface-2 px-1.5 py-px font-mono text-[0.7rem] text-faint uppercase">
                    {s.type}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[0.72rem] text-faint">
                    {s.type === "stdio" ? [s.command, ...s.args].filter(Boolean).join(" ") : s.url}
                  </span>
                  <span className="shrink-0 text-[0.74rem] text-faint tabular-nums">
                    {t("mcp.toolCount", { count: s.tools.length })}
                  </span>
                  <Button size="icon-sm" variant="ghost" onClick={() => void remove(s.name)} aria-label={t("common.delete")}>
                    <Trash2 />
                  </Button>
                </div>
                {s.error ? <p className="mt-1.5 text-[0.78rem] text-danger">{s.error}</p> : null}
                {s.tools.length ? (
                  <ul className="mt-1.5 flex flex-wrap gap-1.5">
                    {s.tools.map((tool) => (
                      <li
                        key={tool.name}
                        title={tool.description}
                        className="rounded-full border border-border bg-surface px-2 py-0.5 font-mono text-[0.72rem] text-muted"
                      >
                        {tool.name}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-[var(--radius)] border border-border p-3">
        <h3 className="mb-1 flex items-center gap-1.5 text-[0.86rem] font-medium">
          <Plug className="size-3.5 text-accent" /> {t("mcp.addTitle")}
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
      </section>

      <section className="rounded-[var(--radius)] border border-border p-3">
        <h3 className="mb-1 text-[0.86rem] font-medium">{t("mcp.importTitle")}</h3>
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
      </section>

      <section className="rounded-[var(--radius)] border border-border bg-surface-2 p-3">
        <h3 className="mb-1 text-[0.86rem] font-medium">{t("mcp.exposeTitle")}</h3>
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
      </section>
    </div>
  );
}
