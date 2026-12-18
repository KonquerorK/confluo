import { useQueryClient } from "@tanstack/react-query";
import { Activity, Blocks, Cable, Check, Copy, HardDrive, KeyRound, Monitor, Moon, Palette, Plug, Server, Shield, SlidersHorizontal, Sun, Trash2, Upload, Volume2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api, toAppError } from "@/lib/api";
import {
  ACCENTS,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  isHexColor,
  MONO_FONTS,
  PALETTES,
  paletteId,
  resolveCustomPalette,
  UI_FONTS,
} from "@/lib/appearance";
import type { Dict } from "@/i18n/fr";
import type { AppSettings, AppearanceSettings } from "@/lib/contract";
import {
  CUSTOM_FONT_PREFIX,
  loadCustomFonts,
  makeCustomFont,
  registerCustomFonts,
  saveCustomFonts,
  type CustomFont,
} from "@/lib/customFonts";
import { pickFile } from "@/lib/picker";
import { keys, useModels, useSaveSettings, useServerStatus, useSettings } from "@/lib/queries";
import { useUi, type SettingsTab } from "@/lib/store";
import { cn, copyText } from "@/lib/utils";
import { Button } from "../ui/button";
import { NumberStepper } from "../ui/number-stepper";
import { Field, Input, Select } from "../ui/input";
import { Dialog, DialogContent, Switch, Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/overlay";
import { CustomPalettes } from "./CustomPalettes";
import { ModelsTab } from "./ModelsTab";
import { DiagnosticsTab } from "./DiagnosticsTab";
import { IntegrationsTab } from "./IntegrationsTab";
import { McpTab } from "./McpTab";
import { ProvidersTab } from "./ProvidersTab";
import { VoiceTab } from "./VoiceTab";

type PaletteKey = keyof Dict["appearance"]["palettes"];

type Update = (fn: (s: AppSettings) => AppSettings) => void;

function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-[var(--radius)] border border-border bg-bg p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            "cf-press flex items-center gap-1.5 rounded px-2.5 py-1 text-[0.82rem] [&_svg]:size-3.5",
            o.value === value ? "bg-surface-2 text-fg shadow-sm" : "text-muted hover:text-fg",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function CopyField({ value }: { value: string }) {
  const { t } = useTranslation();
  const [done, setDone] = useState(false);
  return (
    <div className="flex gap-2">
      <Input readOnly value={value} className="font-mono" onFocus={(e) => e.target.select()} />
      <Button
        onClick={() =>
          void copyText(value).then((ok) => {
            if (!ok) return;
            setDone(true);
            setTimeout(() => setDone(false), 1200);
          })
        }
        aria-label={t("common.copy")}
      >
        {done ? <Check /> : <Copy />}
      </Button>
    </div>
  );
}

function GeneralTab({ s, update }: { s: AppSettings; update: Update }) {
  const { t } = useTranslation();
  const { data: models = [] } = useModels();
  return (
    <div>
      <Field label={t("settings.language")} htmlFor="st-lang">
        <Select
          id="st-lang"
          value={s.language}
          onChange={(e) => update((x) => ({ ...x, language: e.target.value as AppSettings["language"] }))}
        >
          <option value="fr">Français</option>
          <option value="en">English</option>
        </Select>
      </Field>
      <Field label={t("settings.profileEmail")} hint={t("settings.profileEmailHint")} htmlFor="st-email">
        <Input
          id="st-email"
          type="email"
          value={s.profileEmail}
          onChange={(e) => update((x) => ({ ...x, profileEmail: e.target.value }))}
          className="w-64"
          maxLength={254}
          spellCheck={false}
        />
      </Field>
      <Field label={t("settings.sendOnEnter")} hint={t("settings.sendOnEnterHint")}>
        <Switch
          checked={s.sendOnEnter}
          onCheckedChange={(v) => update((x) => ({ ...x, sendOnEnter: v }))}
          aria-label={t("settings.sendOnEnter")}
        />
      </Field>
      <Field label={t("settings.defaultModel")} htmlFor="st-model">
        <Select
          id="st-model"
          value={s.defaultModel ?? ""}
          onChange={(e) => update((x) => ({ ...x, defaultModel: e.target.value || null }))}
          className="max-w-64"
        >
          <option value="">{t("settings.firstAvailable")}</option>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.displayName} — {m.id}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  );
}

function AppearanceTab({ s, update }: { s: AppSettings; update: Update }) {
  const { t } = useTranslation();
  const a = s.appearance;
  const set = (patch: Partial<AppearanceSettings>) =>
    update((x) => ({ ...x, appearance: { ...x.appearance, ...patch } }));
  const [hex, setHex] = useState(a.accent);
  useEffect(() => setHex(a.accent), [a.accent]);
  const [customFonts, setCustomFonts] = useState<CustomFont[]>(() => loadCustomFonts());
  const [fontError, setFontError] = useState<string | null>(null);
  const [fontBusy, setFontBusy] = useState(false);

  const importFont = async (target: "ui" | "mono") => {
    setFontError(null);
    const path = await pickFile({
      title: t("appearance.pickFont"),
      filters: [{ name: t("appearance.fontFiles"), extensions: ["woff2", "woff", "ttf", "otf"] }],
    });
    if (!path) return;
    setFontBusy(true);
    try {
      const file = await api.readFontFile(path);
      const font = makeCustomFont(file.name, file.base64, file.sizeBytes);
      await registerCustomFonts([font]);
      const next = [...customFonts, font];
      setCustomFonts(next);
      saveCustomFonts(next);
      set(target === "ui" ? { fontUi: `${CUSTOM_FONT_PREFIX}${font.id}` } : { fontMono: `${CUSTOM_FONT_PREFIX}${font.id}` });
    } catch (e) {
      setFontError(toAppError(e).message);
    } finally {
      setFontBusy(false);
    }
  };

  const removeFont = (id: string) => {
    const next = customFonts.filter((f) => f.id !== id);
    setCustomFonts(next);
    saveCustomFonts(next);
    const value = `${CUSTOM_FONT_PREFIX}${id}`;
    if (a.fontUi === value) set({ fontUi: "Inter" });
    if (a.fontMono === value) set({ fontMono: "JetBrains Mono" });
  };

  return (
    <div>
      <Field label={t("appearance.theme")}>
        <Segmented
          label={t("appearance.theme")}
          value={a.theme}
          onChange={(theme) => set({ theme })}
          options={[
            { value: "dark", label: <><Moon /> {t("appearance.dark")}</> },
            { value: "light", label: <><Sun /> {t("appearance.light")}</> },
            { value: "system", label: <><Monitor /> {t("appearance.system")}</> },
          ]}
        />
      </Field>
      <Field label={t("appearance.palette")} hint={t("appearance.paletteHint")} stacked>
        <div role="radiogroup" aria-label={t("appearance.palette")} className="grid grid-cols-3 gap-2">
          {PALETTES.map((p) => {
            const light = typeof document !== "undefined" && document.documentElement.dataset.theme === "light";
            const [bg, surface, tone2, tone3] = light ? p.light : p.dark;
            const selected = !resolveCustomPalette(a) && paletteId(a.palette) === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => set({ palette: p.id })}
                className={cn(
                  "cf-press flex items-center gap-2.5 rounded-[var(--radius)] border p-1.5 text-left text-[0.84rem] hover:border-border-strong",
                  selected ? "border-accent bg-accent-soft text-fg" : "border-border text-muted",
                )}
              >
                <span className="relative h-8 w-14 shrink-0 overflow-hidden rounded border border-black/15" style={{ background: bg }}>
                  <span className="absolute inset-y-0 right-0 w-5" style={{ background: surface }} />
                  <span className="absolute bottom-1.5 left-1.5 size-2.5 rounded-full" style={{ background: a.accent }} />
                  <span className="absolute bottom-1.5 left-[1.1rem] size-2.5 rounded-full" style={{ background: tone2 }} />
                  <span className="absolute bottom-1.5 left-[1.85rem] size-2.5 rounded-full" style={{ background: tone3 }} />
                </span>
                <span className="truncate">{t(`appearance.palettes.${p.id as PaletteKey}`)}</span>
              </button>
            );
          })}
        </div>
      </Field>
      <Field label={t("appearance.customTitle")} hint={t("appearance.customHint")} stacked>
        <CustomPalettes a={a} set={set} />
      </Field>
      <Field label={t("appearance.accent")} hint={t("appearance.accentHint")} stacked>
        <div className="flex flex-wrap items-center gap-2">
          {ACCENTS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => set({ accent: c })}
              aria-label={c}
              aria-pressed={a.accent.toLowerCase() === c}
              className={cn(
                "size-6 rounded-full border-2 transition-transform hover:scale-110",
                a.accent.toLowerCase() === c ? "border-fg" : "border-transparent",
              )}
              style={{ background: c }}
            />
          ))}
          <div className="ml-2 flex items-center gap-1.5">
            <span className="size-6 rounded border border-border" style={{ background: isHexColor(hex) ? hex : "transparent" }} />
            <Input
              value={hex}
              onChange={(e) => {
                setHex(e.target.value);
                if (isHexColor(e.target.value)) set({ accent: e.target.value.toLowerCase() });
              }}
              aria-label={t("appearance.hex")}
              aria-invalid={!isHexColor(hex)}
              className={cn("w-24 font-mono", !isHexColor(hex) && "border-danger")}
              maxLength={7}
              spellCheck={false}
            />
          </div>
        </div>
      </Field>
      <Field label={t("appearance.fontUi")} htmlFor="ap-ui">
        <Select id="ap-ui" value={a.fontUi} onChange={(e) => set({ fontUi: e.target.value })} className="w-48">
          {UI_FONTS.map((f) => (
            <option key={f.name} value={f.name} style={{ fontFamily: f.stack }}>
              {f.name}
            </option>
          ))}
          {customFonts.map((f) => (
            <option key={f.id} value={`${CUSTOM_FONT_PREFIX}${f.id}`} style={{ fontFamily: `"${f.family}"` }}>
              {f.name} ({t("appearance.customTag")})
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("appearance.fontMono")} htmlFor="ap-mono">
        <Select id="ap-mono" value={a.fontMono} onChange={(e) => set({ fontMono: e.target.value })} className="w-48">
          {MONO_FONTS.map((f) => (
            <option key={f.name} value={f.name} style={{ fontFamily: f.stack }}>
              {f.name}
            </option>
          ))}
          {customFonts.map((f) => (
            <option key={f.id} value={`${CUSTOM_FONT_PREFIX}${f.id}`} style={{ fontFamily: `"${f.family}"` }}>
              {f.name} ({t("appearance.customTag")})
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("appearance.customFonts")} hint={t("appearance.customFontsHint")} stacked>
        <div className="flex flex-col gap-2">
          {customFonts.length ? (
            <ul className="flex flex-col gap-1">
              {customFonts.map((f) => (
                <li
                  key={f.id}
                  className="flex items-center gap-2 rounded-[var(--radius)] border border-border bg-surface px-2.5 py-1.5 text-[0.82rem]"
                >
                  <span className="min-w-0 flex-1 truncate font-medium">{f.name}</span>
                  <span className="shrink-0 text-[0.72rem] text-faint tabular-nums">
                    {Math.max(1, Math.round(f.sizeBytes / 1024))} Ko
                  </span>
                  <Button
                    size="sm"
                    variant={a.fontUi === `${CUSTOM_FONT_PREFIX}${f.id}` ? "accent" : "outline"}
                    onClick={() => set({ fontUi: `${CUSTOM_FONT_PREFIX}${f.id}` })}
                  >
                    {t("appearance.useFont")}
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`${t("common.delete")} ${f.name}`}
                    title={t("common.delete")}
                    onClick={() => removeFont(f.id)}
                  >
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[0.8rem] text-faint">{t("appearance.customFontsEmpty")}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={fontBusy} onClick={() => void importFont("ui")}>
              <Upload /> {t("appearance.importFont")}
            </Button>
            <Button size="sm" variant="ghost" disabled={fontBusy} onClick={() => void importFont("mono")}>
              <Upload /> {t("appearance.importMonoFont")}
            </Button>
          </div>
          {fontError ? (
            <p role="alert" className="text-[0.8rem] text-danger">
              {fontError}
            </p>
          ) : null}
        </div>
      </Field>
      <Field label={t("appearance.fontSize")} hint={`${a.fontSize} px`} htmlFor="ap-size">
        <NumberStepper
          id="ap-size"
          label={t("appearance.fontSize")}
          value={a.fontSize}
          min={FONT_SIZE_MIN}
          max={FONT_SIZE_MAX}
          step={1}
          unit="px"
          presets={[12, 14, 16, 18].map((px) => ({ label: `${px} px`, value: px }))}
          onChange={(fontSize) => set({ fontSize })}
        />
      </Field>
      <Field label={t("appearance.density")}>
        <Segmented
          label={t("appearance.density")}
          value={a.density}
          onChange={(density) => set({ density })}
          options={[
            { value: "compact", label: t("appearance.compact") },
            { value: "comfortable", label: t("appearance.comfortable") },
          ]}
        />
      </Field>
      <Field label={t("appearance.animations")} hint={t("appearance.animationsHint")}>
        <Switch
          checked={a.animations}
          onCheckedChange={(animations) => set({ animations })}
          aria-label={t("appearance.animations")}
        />
      </Field>
      <div className="mt-4 rounded-[var(--radius)] border border-border bg-surface-2 p-3">
        <div className="text-[0.72rem] font-semibold tracking-wider text-faint uppercase">{t("appearance.preview")}</div>
        <p className="mt-1.5 text-[0.95rem]">
          {t("appearance.previewText")} <span className="text-accent-text">Confluo</span>.
        </p>
        <pre className="mt-2 rounded border border-border bg-[var(--code-bg)] px-2 py-1.5 font-mono text-[0.82rem]">
          <span className="hljs-keyword">const</span> sources = [<span className="hljs-string">"cloud"</span>,{" "}
          <span className="hljs-string">"local"</span>];
        </pre>
      </div>
    </div>
  );
}

function ServerTab({ s, update }: { s: AppSettings; update: Update }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const status = useServerStatus();
  const [port, setPort] = useState(String(s.server.port));
  const [cors, setCors] = useState(s.server.corsOrigins.join("\n"));
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const url = `http://127.0.0.1:${s.server.port}/v1`;
  const setServer = (patch: Partial<AppSettings["server"]>) =>
    update((x) => ({ ...x, server: { ...x.server, ...patch } }));

  const commitPort = () => {
    const n = Number(port);
    if (Number.isInteger(n) && n >= 1024 && n <= 65535) setServer({ port: n });
    else setPort(String(s.server.port));
  };

  const commitCors = () => {
    const list = cors
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (list.every((o) => /^https?:\/\/\S+$/.test(o))) {
      setError(null);
      setServer({ corsOrigins: list });
    } else setError(t("server.corsInvalid"));
  };

  const regen = async () => {
    try {
      setToken(await api.regenerateServerToken());
      void qc.invalidateQueries({ queryKey: keys.server });
    } catch (e) {
      setError(toAppError(e).message);
    }
  };

  const st = status.data;
  return (
    <div>
      <div className="mb-2 flex items-center gap-2 rounded-[var(--radius)] border border-border bg-surface-2 px-3 py-2 text-[0.85rem]">
        <span className={cn("size-2 rounded-full", st?.running ? "bg-ok" : "bg-faint")} />
        <span className="flex-1">
          {st?.running ? t("server.running", { url: st.url ?? url }) : t("server.stopped")}
        </span>
        {st?.error ? <span className="text-danger">{st.error}</span> : null}
      </div>
      <Field label={t("server.enabled")} hint={t("server.enabledHint")}>
        <Switch checked={s.server.enabled} onCheckedChange={(v) => setServer({ enabled: v })} aria-label={t("server.enabled")} />
      </Field>
      <Field label={t("server.url")} stacked>
        <CopyField value={url} />
      </Field>
      <Field label={t("server.port")} hint={t("server.portHint")} htmlFor="sv-port">
        <Input
          id="sv-port"
          inputMode="numeric"
          value={port}
          onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))}
          onBlur={commitPort}
          onKeyDown={(e) => e.key === "Enter" && commitPort()}
          className="w-24 font-mono"
        />
      </Field>
      <Field label={t("server.requireToken")} hint={t("server.requireTokenHint")}>
        <Switch
          checked={s.server.requireToken}
          onCheckedChange={(v) => setServer({ requireToken: v })}
          aria-label={t("server.requireToken")}
        />
      </Field>
      <Field
        label={t("server.token")}
        hint={st?.hasToken ? t("server.tokenSet") : t("server.tokenUnset")}
        stacked={token !== null}
      >
        {token ? (
          <div className="flex flex-col gap-1.5">
            <CopyField value={token} />
            <p className="text-[0.78rem] text-warn">{t("server.tokenOnce")}</p>
          </div>
        ) : (
          <Button onClick={() => void regen()}>
            <KeyRound /> {t("server.regenerate")}
          </Button>
        )}
      </Field>
      <Field label={t("server.cors")} hint={t("server.corsHint")} htmlFor="sv-cors" stacked>
        <textarea
          id="sv-cors"
          value={cors}
          onChange={(e) => setCors(e.target.value)}
          onBlur={commitCors}
          rows={3}
          placeholder="http://localhost:3000"
          spellCheck={false}
          className="w-full rounded-[var(--radius)] border border-border bg-bg px-2.5 py-1.5 font-mono text-[0.82rem] outline-none focus:border-accent"
        />
      </Field>
      <Field label={t("server.logPrompts")} hint={t("server.logPromptsHint")}>
        <Switch checked={s.server.logPrompts} onCheckedChange={(v) => setServer({ logPrompts: v })} aria-label={t("server.logPrompts")} />
      </Field>
      {error ? <p className="py-2 text-[0.82rem] text-danger">{error}</p> : null}
      <p className="pt-3 text-[0.78rem] text-faint">{t("server.clientsHint")}</p>
    </div>
  );
}

function PrivacyTab({ s, update }: { s: AppSettings; update: Update }) {
  const { t } = useTranslation();
  return (
    <div>
      <Field label={t("privacy.mode")} hint={t("privacy.modeHint")}>
        <Switch checked={s.privacyMode} onCheckedChange={(v) => update((x) => ({ ...x, privacyMode: v }))} aria-label={t("privacy.mode")} />
      </Field>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-[0.84rem] text-muted">
        <li>{t("privacy.point1")}</li>
        <li>{t("privacy.point2")}</li>
        <li>{t("privacy.point3")}</li>
      </ul>
    </div>
  );
}

const TABS: { id: SettingsTab; icon: ReactNode }[] = [
  { id: "general", icon: <SlidersHorizontal /> },
  { id: "providers", icon: <Plug /> },
  { id: "models", icon: <HardDrive /> },
  { id: "mcp", icon: <Cable /> },
  { id: "voice", icon: <Volume2 /> },
  { id: "appearance", icon: <Palette /> },
  { id: "server", icon: <Server /> },
  { id: "integrations", icon: <Blocks /> },
  { id: "diagnostics", icon: <Activity /> },
  { id: "privacy", icon: <Shield /> },
];

export function SettingsDialog() {
  const { t } = useTranslation();
  const open = useUi((s) => s.settingsOpen);
  const tab = useUi((s) => s.settingsTab);
  const setTab = useUi((s) => s.setSettingsTab);
  const close = useUi((s) => s.closeSettings);
  const { data: settings } = useSettings();
  const save = useSaveSettings();
  const [error, setError] = useState<string | null>(null);

  const update: Update = (fn) => {
    if (!settings) return;
    setError(null);
    save(fn(structuredClone(settings))).catch((e: unknown) => setError(toAppError(e).message));
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent title={t("settings.title")} className="h-[min(86vh,42rem)] w-[min(94vw,54rem)]">
        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as SettingsTab)}
          orientation="vertical"
          className="flex min-h-0 flex-1"
        >
          <TabsList className="w-48 shrink-0 border-r border-border p-2">
            {TABS.map((x) => (
              <TabsTrigger key={x.id} value={x.id}>
                {x.icon} {t(`settings.tabs.${x.id}`)}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="min-w-0 flex-1 overflow-y-auto px-5 py-3">
            {error ? (
              <p role="alert" className="mb-2 rounded border border-danger/40 bg-danger/10 px-3 py-1.5 text-[0.82rem] text-danger">
                {error}
              </p>
            ) : null}
            {settings ? (
              <>
                <TabsContent value="general">
                  <GeneralTab s={settings} update={update} />
                </TabsContent>
                <TabsContent value="providers">
                  <ProvidersTab />
                </TabsContent>
                <TabsContent value="models">
                  <ModelsTab />
                </TabsContent>
                <TabsContent value="mcp">
                  <McpTab />
                </TabsContent>
                <TabsContent value="appearance">
                  <AppearanceTab s={settings} update={update} />
                </TabsContent>
                <TabsContent value="server">
                  <ServerTab s={settings} update={update} />
                </TabsContent>
                <TabsContent value="integrations">
                  <IntegrationsTab />
                </TabsContent>
                <TabsContent value="diagnostics">
                  <DiagnosticsTab />
                </TabsContent>
                <TabsContent value="voice">
                  <VoiceTab s={settings} update={update} />
                </TabsContent>
                <TabsContent value="privacy">
                  <PrivacyTab s={settings} update={update} />
                </TabsContent>
              </>
            ) : (
              <p className="text-[0.85rem] text-muted">{t("common.loading")}</p>
            )}
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
