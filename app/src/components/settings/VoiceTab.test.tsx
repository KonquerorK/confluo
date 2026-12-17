import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import "../../i18n";
import type { AppSettings } from "@/lib/contract";
import { DEFAULT_SETTINGS, resetMock } from "@/lib/mock";
import { createQueryClient } from "@/lib/queries";
import { VoiceTab } from "./VoiceTab";

function Harness({ onChange }: { onChange: (s: AppSettings) => void }) {
  const [s, setS] = useState<AppSettings>(() => structuredClone(DEFAULT_SETTINGS));
  return (
    <VoiceTab
      s={s}
      update={(fn) =>
        setS((prev) => {
          const next = fn(structuredClone(prev));
          onChange(next);
          return next;
        })
      }
    />
  );
}

describe("VoiceTab", () => {
  beforeEach(() => resetMock({ delay: 0 }));

  it("modifie les réglages de lecture et de dictée", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    let current: AppSettings = structuredClone(DEFAULT_SETTINGS);
    render(
      <QueryClientProvider client={createQueryClient()}>
        <Harness onChange={(s) => (current = s)} />
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole("switch", { name: "Lire les réponses à voix haute" }));
    expect(current.voice.speakReplies).toBe(true);

    const model = screen.getByLabelText("Modèle de transcription");
    await user.clear(model);
    await user.type(model, "whisper-large-v3");
    expect(current.voice.transcribeModel).toBe("whisper-large-v3");

    await user.selectOptions(screen.getByLabelText("Langue de dictée"), "fr-FR");
    expect(current.voice.language).toBe("fr-FR");

    expect(screen.getByRole("button", { name: /Lire un test/ })).toBeInTheDocument();
  });
});

describe("VoiceTab — dictée locale et test de voix", () => {
  beforeEach(() => resetMock({ delay: 0 }));

  it("choisit la source de dictée et affiche la progression du modèle local", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    const { resetWhisperForTests } = await import("@/lib/whisper");
    resetWhisperForTests({ phase: "downloading", progress: 0.42 });
    let current: AppSettings = structuredClone(DEFAULT_SETTINGS);
    render(
      <QueryClientProvider client={createQueryClient()}>
        <Harness onChange={(s) => (current = s)} />
      </QueryClientProvider>,
    );
    expect(screen.getByLabelText("Source de la dictée")).toHaveValue("local");
    const bar = screen.getByRole("progressbar", { name: "Modèle de dictée local" });
    expect(bar).toHaveAttribute("aria-valuenow", "42");
    expect(screen.getByText(/Téléchargement du modèle de dictée… · 42 %/)).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Source de la dictée"), "provider");
    expect(current.voice.transcribeSource).toBe("provider");
    resetWhisperForTests();
  });

  it("signale une erreur si la lecture de test ne peut pas démarrer", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createQueryClient()}>
        <Harness onChange={() => {}} />
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole("button", { name: /Lire un test/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/synthèse|voix|lecture/i);
  });
});
