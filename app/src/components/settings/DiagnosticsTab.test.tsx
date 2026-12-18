import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { resetMock } from "@/lib/mock";
import { createQueryClient } from "@/lib/queries";
import { DiagnosticsTab, curlFor, hostOf } from "./DiagnosticsTab";

function renderTab() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <DiagnosticsTab />
    </QueryClientProvider>,
  );
}

describe("DiagnosticsTab", () => {
  beforeEach(() => resetMock({ delay: 0 }));
  afterEach(() => vi.restoreAllMocks());

  it("affiche le journal des requêtes avec route, statut et erreur masquée", { timeout: 20_000 }, async () => {
    renderTab();
    expect(await screen.findAllByText("demo/confluo-demo")).toHaveLength(2);
    // Deux entrées simulées : Chat direct OK et passerelle en erreur.
    expect(screen.getByText("Chat direct")).toBeInTheDocument();
    expect(screen.getByText("Passerelle locale")).toBeInTheDocument();
    expect(screen.getByText(/clé refusée \(clé masquée\)/)).toBeInTheDocument();
    expect(screen.getAllByText("Clé présente").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("example.invalid").length).toBeGreaterThanOrEqual(1);
  });

  it("teste un fournisseur et affiche le nombre de modèles", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findAllByText("demo/confluo-demo");

    await user.selectOptions(screen.getByLabelText("Fournisseur à tester"), "demo");
    await user.click(screen.getByRole("button", { name: "Tester" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/2 modèles disponibles/);
    expect(screen.getByRole("status")).toHaveTextContent(/demo\/echo-large/);
  });

  it("affiche l'échec réel d'un fournisseur injoignable", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findAllByText("demo/confluo-demo");

    await user.selectOptions(screen.getByLabelText("Fournisseur à tester"), "ollama");
    await user.click(screen.getByRole("button", { name: "Tester" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/Échec du test/);
    expect(screen.getByRole("status")).toHaveTextContent(/Ollama ne répond pas/);
  });

  it("copie une requête en curl avec la clé masquée puis efface le journal", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderTab();
    await screen.findAllByText("demo/confluo-demo");

    const buttons = screen.getAllByRole("button", { name: /Copier en curl/ });
    await user.click(buttons[0]!);
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0]![0] as string;
    expect(copied).toContain("curl -sS");
    expect(copied).toContain("<clé demo>");
    expect(copied).not.toMatch(/Bearer sk-/);

    await user.click(screen.getByRole("button", { name: "Effacer le journal" }));
    expect(await screen.findByText("Aucune requête enregistrée pour le moment.")).toBeInTheDocument();
  });

  it("construit un curl valide et extrait l'hôte", () => {
    const curl = curlFor(
      {
        id: "x",
        ts: new Date().toISOString(),
        source: "openai",
        model: "gpt-4o",
        inputTokens: 1,
        outputTokens: 2,
        latencyMs: 10,
        status: "ok",
        errorRedacted: null,
        client: "chat",
      },
      "https://api.openai.com/v1/",
    );
    expect(curl).toContain("https://api.openai.com/v1/chat/completions");
    expect(curl).toContain('"model":"gpt-4o"');
    expect(
      hostOf({
        config: {
          id: "openai",
          kind: "openai",
          displayName: "OpenAI",
          baseUrl: "https://api.openai.com/v1",
          headers: {},
          enabled: true,
          local: false,
        },
        hasApiKey: false,
      }),
    ).toBe("api.openai.com");
  });
});
