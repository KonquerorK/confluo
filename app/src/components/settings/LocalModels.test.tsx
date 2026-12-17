import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import "../../i18n";
import { resetMock } from "@/lib/mock";
import { createQueryClient } from "@/lib/queries";
import { LocalModels } from "./LocalModels";

function renderPanel() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <LocalModels />
    </QueryClientProvider>,
  );
}

describe("LocalModels", () => {
  beforeEach(() => resetMock({ delay: 0 }));

  it("affiche l'état vide puis importe un GGUF et le charge", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    renderPanel();
    expect(await screen.findByText(/Aucun modèle local/)).toBeInTheDocument();

    await user.type(
      screen.getByLabelText("Chemin d'un fichier .gguf ou d'un dossier"),
      "C:\\Models\\Qwen2.5-Coder-3B-Q4_K_M.gguf",
    );
    await user.click(screen.getByRole("button", { name: /Importer/ }));

    expect(await screen.findByText("Qwen2.5-Coder-3B-Q4_K_M")).toBeInTheDocument();
    expect(screen.getByText("GGUF v3")).toBeInTheDocument();
    expect(screen.getByText("Q4_K_M")).toBeInTheDocument();
    expect(screen.getByText("1.8 Go")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Charger/ }));
    await waitFor(() => expect(screen.getByText("chargé")).toBeInTheDocument());
    expect(await screen.findByText(/est prêt/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retirer de la liste" }));
    await waitFor(() => expect(screen.getByText(/Aucun modèle local/)).toBeInTheDocument());
  });

  it("signale un chemin vide sans appel", async () => {
    const user = userEvent.setup();
    renderPanel();
    await screen.findByText(/Aucun modèle local/);
    const button = screen.getByRole("button", { name: /Importer/ });
    expect(button).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /Analyser les dossiers/ }));
    expect(await screen.findByText(/Aucun nouveau modèle/)).toBeInTheDocument();
  });
});
