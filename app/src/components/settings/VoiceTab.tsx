/**
 * Réglages voix : lecture des réponses (voix système Windows via SAPI, ou
 * SpeechSynthesis dans un navigateur) et dictée — Whisper local intégré
 * (téléchargé au premier usage avec progression) ou API compatible OpenAI.
 */
import { Download, Loader2, Play, RefreshCw, Square } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AppSettings } from "@/lib/contract";
import { useProviders } from "@/lib/queries";
import { speak, speechSupported, stopSpeaking, useVoices } from "@/lib/voice";
import {
  prepareWhisper,
  useWhisperStatus,
  WHISPER_MODEL,
  WHISPER_MODEL_LABEL,
  whisperPhaseLabelKey,
} from "@/lib/whisper";
import { Button } from "../ui/button";
import { NumberStepper } from "../ui/number-stepper";
import { Field, Input, Select } from "../ui/input";
import { Switch } from "../ui/overlay";

type Update = (fn: (s: AppSettings) => AppSettings) => void;

const LANGS = ["", "fr-FR", "en-US", "en-GB", "es-ES", "de-DE"];

export function VoiceTab({ s, update }: { s: AppSettings; update: Update }) {
  const { t } = useTranslation();
  const v = s.voice;
  const source = v.transcribeSource === "provider" ? "provider" : "local";
  const set = (patch: Partial<AppSettings["voice"]>) =>
    update((x) => ({ ...x, voice: { ...x.voice, ...patch } }));
  const voices = useVoices();
  const { data: providers = [] } = useProviders();
  const whisper = useWhisperStatus();
  const [testError, setTestError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);

  const pct = whisper.progress !== null ? Math.round(Math.min(1, whisper.progress) * 100) : null;
  const busy = whisper.phase === "downloading" || whisper.phase === "loading" || whisper.phase === "transcribing";
  const ready = whisper.phase === "ready";
  const ttsSupported = speechSupported();

  const runTest = async () => {
    setTestError(null);
    if (!ttsSupported) {
      setTestError(t("voice.ttsUnsupported"));
      return;
    }
    setTesting(true);
    try {
      const ok = await speak(t("voice.testSentence"), {
        voiceName: v.ttsVoice,
        rate: v.rate,
        lang: v.language || undefined,
      });
      if (!ok) setTestError(t("voice.testFailed"));
    } catch (e) {
      setTestError(e instanceof Error ? e.message : String(e));
    } finally {
      setTesting(false);
    }
  };

  const download = async () => {
    setPrepareError(null);
    setPreparing(true);
    try {
      await prepareWhisper();
    } catch (e) {
      setPrepareError(e instanceof Error ? e.message : String(e));
    } finally {
      setPreparing(false);
    }
  };

  const phaseLabel = t(whisperPhaseLabelKey(whisper));

  return (
    <div>
      <Field label={t("voice.speakReplies")} hint={t("voice.speakRepliesHint")}>
        <Switch
          checked={v.speakReplies}
          onCheckedChange={(speakReplies) => set({ speakReplies })}
          aria-label={t("voice.speakReplies")}
        />
      </Field>
      <Field
        label={t("voice.ttsVoice")}
        hint={ttsSupported ? t("voice.ttsVoiceHint") : t("voice.ttsUnsupported")}
        htmlFor="vo-voice"
      >
        <Select
          id="vo-voice"
          value={v.ttsVoice ?? ""}
          onChange={(e) => set({ ttsVoice: e.target.value || null })}
          className="w-72"
          disabled={!ttsSupported}
        >
          <option value="">{t("voice.defaultVoice")}</option>
          {voices.map((voice) => (
            <option key={voice.name} value={voice.name}>
              {voice.name}
              {voice.lang ? ` (${voice.lang})` : ""}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("voice.rate")} hint={`× ${v.rate.toFixed(1)}`} htmlFor="vo-rate">
        <NumberStepper
          id="vo-rate"
          label={t("voice.rate")}
          value={v.rate}
          min={0.5}
          max={2}
          step={0.1}
          decimals={1}
          unit="×"
          presets={[0.75, 1, 1.5].map((r) => ({ label: `${r.toString().replace(".", ",")}×`, value: r }))}
          onChange={(rate) => set({ rate })}
        />
      </Field>
      <Field label={t("voice.test")} hint={t("voice.testHint")}>
        <div className="flex flex-col items-end gap-1">
          <div className="flex gap-2">
            <Button onClick={() => void runTest()} disabled={testing}>
              {testing ? <Loader2 className="animate-spin" /> : <Play />} {t("voice.testPlay")}
            </Button>
            <Button variant="ghost" onClick={() => stopSpeaking()}>
              <Square /> {t("voice.testStop")}
            </Button>
          </div>
          {testError ? (
            <p role="alert" className="max-w-72 text-right text-[0.78rem] text-danger">
              {testError}
            </p>
          ) : null}
        </div>
      </Field>

      <Field label={t("voice.source")} hint={t("voice.sourceHint")} htmlFor="vo-source">
        <Select
          id="vo-source"
          value={source}
          onChange={(e) => set({ transcribeSource: e.target.value === "provider" ? "provider" : "local" })}
          className="w-72"
        >
          <option value="local">{t("voice.sourceLocal")}</option>
          <option value="provider">{t("voice.sourceProvider")}</option>
        </Select>
      </Field>

      <Field label={t("voice.whisperTitle")} hint={WHISPER_MODEL_LABEL} stacked>
        <div className="flex flex-col gap-2 rounded-[var(--radius)] border border-border bg-bg/40 p-3" data-whisper-phase={whisper.phase}>
          <div className="flex items-center gap-2 text-[0.84rem]">
            <span
              className={
                ready
                  ? "size-2 rounded-full bg-ok"
                  : whisper.phase === "error"
                    ? "size-2 rounded-full bg-danger"
                    : busy
                      ? "size-2 animate-pulse rounded-full bg-accent"
                      : "size-2 rounded-full bg-faint"
              }
            />
            <span className="min-w-0 flex-1 truncate text-fg">
              {phaseLabel}
              {whisper.phase === "downloading" && pct !== null ? ` · ${pct} %` : ""}
            </span>
            {!ready ? (
              <Button size="sm" variant="outline" onClick={() => void download()} disabled={preparing || whisper.phase === "transcribing"}>
                {preparing || whisper.phase === "downloading" || whisper.phase === "loading" ? (
                  <Loader2 className="animate-spin" />
                ) : whisper.phase === "error" ? (
                  <RefreshCw />
                ) : (
                  <Download />
                )}
                {whisper.phase === "error" ? t("voice.retryDownload") : t("voice.downloadModel")}
              </Button>
            ) : null}
          </div>
          {whisper.phase === "downloading" ? (
            <div
              role="progressbar"
              aria-label={t("voice.whisperTitle")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct ?? undefined}
              className="h-1.5 overflow-hidden rounded-full bg-surface-2"
            >
              <div
                className="cf-grow h-full rounded-full bg-accent transition-[width]"
                style={{ width: `${pct ?? 5}%` }}
              />
            </div>
          ) : null}
          {whisper.file && whisper.phase === "downloading" ? (
            <span className="truncate font-mono text-[0.72rem] text-faint">{whisper.file}</span>
          ) : null}
          {prepareError || (whisper.phase === "error" && whisper.message) ? (
            <p role="alert" className="text-[0.78rem] break-words text-danger">
              {prepareError ?? whisper.message}
            </p>
          ) : (
            <p className="text-[0.76rem] text-faint">{t("voice.whisperHint", { model: WHISPER_MODEL })}</p>
          )}
        </div>
      </Field>

      <Field label={t("voice.transcribeProvider")} hint={t("voice.transcribeProviderHint")} htmlFor="vo-provider">
        <Select
          id="vo-provider"
          value={v.transcribeProvider ?? ""}
          onChange={(e) => set({ transcribeProvider: e.target.value || null })}
          className="w-64"
        >
          <option value="">{t("voice.autoProvider")}</option>
          {providers.map((p) => (
            <option key={p.config.id} value={p.config.id}>
              {p.config.displayName} ({p.config.id})
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("voice.transcribeModel")} hint={t("voice.transcribeModelHint")} htmlFor="vo-model">
        <Input
          id="vo-model"
          value={v.transcribeModel}
          onChange={(e) => set({ transcribeModel: e.target.value })}
          className="w-48 font-mono"
          spellCheck={false}
          maxLength={128}
        />
      </Field>
      <Field label={t("voice.dictationLanguage")} htmlFor="vo-lang">
        <Select
          id="vo-lang"
          value={v.language ?? ""}
          onChange={(e) => set({ language: e.target.value || null })}
          className="w-48"
        >
          {LANGS.map((l) => (
            <option key={l} value={l}>
              {l || t("voice.autoLanguage")}
            </option>
          ))}
        </Select>
      </Field>
      <p className="mt-3 text-[0.78rem] text-faint">{t("voice.privacyHint")}</p>
    </div>
  );
}
