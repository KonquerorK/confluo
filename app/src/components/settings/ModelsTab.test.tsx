import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import "../../i18n";
import { resetMock } from "@/lib/mock";
import { createQueryClient } from "@/lib/queries";
import { ModelsTab } from "./ModelsTab";

function renderTab() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <ModelsTab />
    </QueryClientProvider>,
  );
}

describe("ModelsTab", () => {
  beforeEach(() => resetMock({ delay: 0 }));

  it("bascule entre hubs, Ollama, LM Studio et import local", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    renderTab();
    expect(screen.getByRole("heading", { name: /Télécharger un modèle/ })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Ollama" }));
    expect(screen.getByRole("heading", { name: /Modèles Ollama installés/ })).toBeInTheDocument();
    expect(await screen.findByText("llama3.2:3b")).toBeInTheDocument();
    expect(screen.getAllByText("Q4_K_M").length).toBeGreaterThan(0);

    await user.click(screen.getByRole("tab", { name: "LM Studio" }));
    expect(screen.getByRole("heading", { name: /Modèles LM Studio/ })).toBeInTheDocument();
    expect(await screen.findByText("Llama-3.2-3B-Instruct-Q4_K_M")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Import local" }));
    expect(screen.getByRole("heading", { name: /Modèles locaux/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Parcourir un fichier/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Parcourir un dossier/ })).toBeInTheDocument();
  });
});
