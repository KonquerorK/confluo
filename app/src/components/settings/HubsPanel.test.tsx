import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import "../../i18n";
import { resetMock } from "@/lib/mock";
import { createQueryClient } from "@/lib/queries";
import { HubsPanel } from "./HubsPanel";

function renderPanel() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <HubsPanel />
    </QueryClientProvider>,
  );
}

describe("HubsPanel", () => {
  beforeEach(() => resetMock({ delay: 40 }));

  it("cherche sur ModelScope, télécharge avec pause/reprise puis charge", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole("tab", { name: "ModelScope" }));
    await user.type(screen.getByRole("textbox"), "qwen{Enter}");
    const repo = await screen.findByText("Qwen/Qwen2.5-7B-Instruct-GGUF");
    await user.click(repo);
    // Fichier découpé en 2 parties.
    expect(await screen.findByText(/model-Q8_0-00001-of-00002\.gguf/)).toBeInTheDocument();
    expect(screen.getByText("2 fichiers")).toBeInTheDocument();

    const buttons = screen.getAllByRole("button", { name: /Télécharger/ });
    const second = buttons[1];
    if (!second) throw new Error("bouton de téléchargement absent");
    await user.click(second);
    expect(await screen.findByText("En cours")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Pause" }));
    expect(await screen.findByText("En pause")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Reprendre" }));
    await waitFor(() => expect(screen.getByText(/Importé dans les modèles locaux/)).toBeInTheDocument(), {
      timeout: 10_000,
    });

    await user.click(screen.getByRole("button", { name: /Charger/ }));
    expect(await screen.findByText(/Le modèle est chargé/)).toBeInTheDocument();
  });

  it("annule et retire un téléchargement", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(screen.getByRole("textbox"), "llama{Enter}");
    await user.click(await screen.findByText("bartowski/Llama-3.2-3B-Instruct-GGUF"));
    const [first] = screen.getAllByRole("button", { name: /Télécharger/ });
    if (!first) throw new Error("bouton de téléchargement absent");
    await user.click(first);
    expect(await screen.findByText("En cours")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Annuler" }));
    expect(await screen.findByText("Annulé")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Supprimer" }));
    await waitFor(() => expect(screen.queryByText("Annulé")).not.toBeInTheDocument());
  });
});
