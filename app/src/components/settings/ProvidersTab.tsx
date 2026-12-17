import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, CircleAlert, HardDrive, Cloud, KeyRound, Loader2, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, toAppError } from "@/lib/api";
import type { ProviderConfig, ProviderEntry, ProviderKind, ProviderTestResult } from "@/lib/contract";
import { configFromPreset, PRESETS, validateProvider } from "@/lib/presets";
import { keys, useProviders } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";
import { Field, Input, Select } from "../ui/input";
import { Switch } from "../ui/overlay";
import { ManualModels } from "./ManualModels";

const KINDS: ProviderKind[] = ["openai", "anthropic", "ollama", "openai_compatible"];

interface Draft {
  config: ProviderConfig;
  isNew: boolean;
  hasApiKey: boolean;
  /** "" = inchangée (sauf `clearKey`). */
  apiKey: string;
  clearKey: boolean;
}

function TestBadge({ result }: { result: ProviderTestResult | "pending" | undefined }) {
  const { t } = useTranslation();
  if (!result) return null;
  if (result === "pending") return <Loader2 className="size-3.5 animate-spin text-muted" />;
  return result.ok ? (
    <span
      className="flex items-center gap-1 text-[0.78rem] text-ok"
      title={result.models?.length ? result.models.join("\n") : undefined}
    >
      <CheckCircle2 className="size-3.5" />
      {t("providers.testOk", { count: result.modelCount ?? 0 })}
    </span>
  ) : (
    <span className="flex items-center gap-1 text-[0.78rem] text-danger" title={result.error?.message}>
      <CircleAlert className="size-3.5" />
      <span className="max-w-56 truncate">{result.error?.message ?? t("providers.testFail")}</span>
    </span>
  );
}

function Editor({
  draft,
  setDraft,
  onSaved,
  onCancel,
}: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const c = draft.config;
  const set = (patch: Partial<ProviderConfig>) => setDraft({ ...draft, config: { ...c, ...patch } });

  const save = async () => {
    const invalid = validateProvider(c);
    if (invalid) {
      setError(t(invalid));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const apiKey = draft.clearKey ? "" : draft.apiKey ? draft.apiKey : null;
      await api.saveProvider({
        config: { ...c, displayName: c.displayName.trim(), baseUrl: c.baseUrl?.trim() || null },
        apiKey,
      });
      onSaved();
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-[var(--radius)] border border-border bg-bg/40 px-4 py-1">
      <Field label={t("providers.kind")} htmlFor="pv-kind">
        <Select id="pv-kind" value={c.kind} onChange={(e) => set({ kind: e.target.value as ProviderKind })}>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`providers.kinds.${k}`)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("providers.id")} hint={t("providers.idHint")} htmlFor="pv-id">
        <Input
          id="pv-id"
          value={c.id}
          disabled={!draft.isNew}
          onChange={(e) => set({ id: e.target.value.toLowerCase() })}
          className="w-56 font-mono"
          maxLength={32}
        />
      </Field>
      <Field label={t("providers.name")} htmlFor="pv-name">
        <Input id="pv-name" value={c.displayName} onChange={(e) => set({ displayName: e.target.value })} className="w-56" maxLength={64} />
      </Field>
      <Field label={t("providers.baseUrl")} hint={t("providers.baseUrlHint")} htmlFor="pv-url" stacked>
        <Input
          id="pv-url"
          value={c.baseUrl ?? ""}
          onChange={(e) => set({ baseUrl: e.target.value })}
          placeholder="https://…/v1"
          className="font-mono"
          spellCheck={false}
        />
      </Field>
      <Field
        label={
          <span className="flex items-center gap-2">
            {t("providers.apiKey")}
            {draft.hasApiKey && !draft.clearKey ? (
              <span className="flex items-center gap-1 rounded-full bg-ok/15 px-1.5 py-px text-[0.7rem] text-ok">
                <KeyRound className="size-3" /> {t("providers.keySet")}
              </span>
            ) : null}
          </span>
        }
        hint={t("providers.apiKeyHint")}
        htmlFor="pv-key"
        stacked
      >
        <div className="flex gap-2">
          <Input
            id="pv-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={draft.apiKey}
            onChange={(e) => setDraft({ ...draft, apiKey: e.target.value, clearKey: false })}
            placeholder={draft.hasApiKey ? "••••••••••••" : "sk-…"}
            className="font-mono"
          />
          {draft.hasApiKey ? (
            <Button variant="ghost" onClick={() => setDraft({ ...draft, apiKey: "", clearKey: !draft.clearKey })}>
              {draft.clearKey ? t("providers.keepKey") : t("providers.removeKey")}
            </Button>
          ) : null}
        </div>
      </Field>
      <Field label={t("providers.models")} hint={t("providers.modelsHint")} stacked>
        <ManualModels models={c.models ?? []} baseUrl={c.baseUrl} onChange={(models) => set({ models })} />
      </Field>
      <Field label={t("providers.local")} hint={t("providers.localHint")}>
        <Switch checked={c.local} onCheckedChange={(v) => set({ local: v })} aria-label={t("providers.local")} />
      </Field>
      <Field label={t("providers.enabled")}>
        <Switch checked={c.enabled} onCheckedChange={(v) => set({ enabled: v })} aria-label={t("providers.enabled")} />
      </Field>
      {error ? <p className="pb-2 text-[0.82rem] text-danger">{error}</p> : null}
      <div className="flex justify-end gap-2 py-3">
        <Button variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button variant="accent" disabled={saving} onClick={() => void save()}>
          {saving ? <Loader2 className="animate-spin" /> : null}
          {t("common.save")}
        </Button>
      </div>
    </div>
  );
}

export function ProvidersTab() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data: providers = [], isLoading } = useProviders();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tests, setTests] = useState<Record<string, ProviderTestResult | "pending">>({});
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: keys.providers }),
      qc.invalidateQueries({ queryKey: keys.models }),
    ]);
  };

  const taken = new Set(providers.map((p) => p.config.id));

  const startNew = (presetKey: string) => {
    const preset = PRESETS.find((p) => p.key === presetKey);
    if (!preset) return;
    setDraft({ config: configFromPreset(preset, taken), isNew: true, hasApiKey: false, apiKey: "", clearKey: false });
  };

  const edit = (p: ProviderEntry) =>
    setDraft({ config: structuredClone(p.config), isNew: false, hasApiKey: p.hasApiKey, apiKey: "", clearKey: false });

  const test = async (id: string) => {
    setTests((s) => ({ ...s, [id]: "pending" }));
    try {
      const r = await api.testProvider(id);
      setTests((s) => ({ ...s, [id]: r }));
    } catch (e) {
      const err = toAppError(e);
      setTests((s) => ({ ...s, [id]: { ok: false, error: { code: err.code, message: err.message } } }));
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm(t("providers.deleteConfirm", { id }))) return;
    try {
      await api.deleteProvider(id);
      await refresh();
    } catch (e) {
      setError(toAppError(e).message);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <Select
          aria-label={t("providers.preset")}
          value=""
          onChange={(e) => {
            startNew(e.target.value);
            e.target.value = "";
          }}
          className="w-72"
        >
          <option value="" disabled>
            {t("providers.addFromPreset")}
          </option>
          {PRESETS.map((p) => (
            <option key={p.key} value={p.key}>
              {p.key === "custom" ? t("providers.custom") : p.displayName}
              {p.local ? ` (${t("models.local").toLowerCase()})` : ""}
            </option>
          ))}
        </Select>
        <Button variant="ghost" onClick={() => startNew("custom")}>
          <Plus /> {t("providers.custom")}
        </Button>
      </div>

      {draft?.isNew ? (
        <Editor
          draft={draft}
          setDraft={setDraft}
          onCancel={() => setDraft(null)}
          onSaved={() => {
            const id = draft.config.id;
            setDraft(null);
            void refresh().then(() => test(id));
          }}
        />
      ) : null}

      {error ? <p className="text-[0.82rem] text-danger">{error}</p> : null}

      <div className="flex flex-col divide-y divide-border rounded-[var(--radius)] border border-border">
        {isLoading ? <div className="p-4 text-[0.85rem] text-muted">{t("common.loading")}</div> : null}
        {!isLoading && providers.length === 0 ? (
          <div className="p-4 text-[0.85rem] text-muted">{t("providers.none")}</div>
        ) : null}
        {providers.map((p) => (
          <div key={p.config.id}>
            <div className="flex items-center gap-3 px-3 py-2">
              {p.config.local ? <HardDrive className="size-4 text-faint" /> : <Cloud className="size-4 text-faint" />}
              <div className="min-w-0 flex-1">
                <div className={cn("flex items-center gap-2 text-[0.9rem]", !p.config.enabled && "text-faint")}>
                  <span className="truncate font-medium">{p.config.displayName}</span>
                  <span className="font-mono text-[0.72rem] text-faint">{p.config.id}</span>
                  {p.hasApiKey ? <KeyRound className="size-3 text-ok" aria-label={t("providers.keySet")} /> : null}
                  {!p.config.enabled ? <span className="text-[0.72rem]">({t("providers.disabled")})</span> : null}
                </div>
                <div className="truncate font-mono text-[0.72rem] text-faint">
                  {p.config.baseUrl ?? t(`providers.kinds.${p.config.kind}`)}
                </div>
              </div>
              <TestBadge result={tests[p.config.id]} />
              <Button size="sm" variant="ghost" onClick={() => void test(p.config.id)}>
                {t("providers.test")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => edit(p)}>
                {t("common.edit")}
              </Button>
              <Button size="icon-sm" variant="ghost" onClick={() => void remove(p.config.id)} aria-label={t("common.delete")}>
                <Trash2 />
              </Button>
            </div>
            {draft && !draft.isNew && draft.config.id === p.config.id ? (
              <div className="px-3 pb-3">
                <Editor
                  draft={draft}
                  setDraft={setDraft}
                  onCancel={() => setDraft(null)}
                  onSaved={() => {
                    setDraft(null);
                    void refresh();
                  }}
                />
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
