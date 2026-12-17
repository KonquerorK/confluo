/**
 * Réglages voix : lecture des réponses (voix système TTS) et dictée
 * (transcription via un fournisseur compatible OpenAI `/audio/transcriptions`).
 */
import { Play, Square } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AppSettings } from "@/lib/contract";
import { useProviders } from "@/lib/queries";
import { speak, speechSupported, stopSpeaking, useVoices } from "@/lib/voice";
import { Button } from "../ui/button";
import { Field, Input, Select } from "../ui/input";
import { Switch } from "../ui/overlay";

type Update = (fn: (s: AppSettings) => AppSettings) => void;

const LANGS = ["", "fr-FR", "en-US", "en-GB", "es-ES", "de-DE"];

export function VoiceTab({ s, update }: { s: AppSettings; update: Update }) {
  const { t } = useTranslation();
  const v = s.voice;
  const set = (patch: Partial<AppSettings["voice"]>) =>
    update((x) => ({ ...x, voice: { ...x.voice, ...patch } }));
  const voices = useVoices();
  const { data: providers = [] } = useProviders();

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
        hint={speechSupported() ? t("voice.ttsVoiceHint") : t("voice.ttsUnsupported")}
        htmlFor="vo-voice"
      >
        <Select
          id="vo-voice"
          value={v.ttsVoice ?? ""}
          onChange={(e) => set({ ttsVoice: e.target.value || null })}
          className="w-72"
          disabled={!speechSupported()}
        >
          <option value="">{t("voice.defaultVoice")}</option>
          {voices.map((voice) => (
            <option key={voice.name} value={voice.name}>
              {voice.name} ({voice.lang})
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("voice.rate")} hint={`× ${v.rate.toFixed(1)}`} htmlFor="vo-rate">
        <input
          id="vo-rate"
          type="range"
          min={0.5}
          max={2}
          step={0.1}
          value={v.rate}
          onChange={(e) => set({ rate: Number(e.target.value) })}
          className="w-48 accent-[var(--accent)]"
        />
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
      <Field label={t("voice.test")} hint={t("voice.testHint")}>
        <div className="flex gap-2">
          <Button
            onClick={() =>
              speak(t("voice.testSentence"), {
                voiceName: v.ttsVoice,
                rate: v.rate,
                lang: v.language || undefined,
              })
            }
            disabled={!speechSupported()}
          >
            <Play /> {t("voice.testPlay")}
          </Button>
          <Button variant="ghost" onClick={() => stopSpeaking()}>
            <Square /> {t("voice.testStop")}
          </Button>
        </div>
      </Field>
      <p className="mt-3 text-[0.78rem] text-faint">{t("voice.privacyHint")}</p>
    </div>
  );
}
