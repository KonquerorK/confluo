import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import "../../i18n";
import { resetMock } from "@/lib/mock";
import { createQueryClient } from "@/lib/queries";
import { AgentProviders } from "./AgentProviders";

function renderSection() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <AgentProviders />
    </QueryClientProvider>,
  );
}

describe("AgentProviders", () => {
  beforeEach(() => {
    resetMock({ delay: 0 });
  });

  it("liste les agents, teste la connexion ACP et enregistre un nouvel agent CLI", { timeout: 30_000 }, async () => {
    const user = userEvent.setup();
    renderSection();
    expect(await screen.findByText("Rovo Dev (démo)")).toBeInTheDocument();

    // Test réel simulé de l'agent ACP.
    await user.click(screen.getByRole("button", { name: "Tester" }));
    expect(await screen.findByText("Connexion ACP réussie.")).toBeInTheDocument();
    expect(screen.getByText("Protocole ACP : version 1")).toBeInTheDocument();

    // Assistant d'ajout : modèle CLI puis enregistrement.
    await user.click(screen.getByRole("button", { name: "Ajouter un agent" }));
    await user.click(screen.getByRole("button", { name: "Enveloppe CLI" }));
    await user.clear(screen.getByLabelText("Identifiant"));
    await user.type(screen.getByLabelText("Identifiant"), "mon-cli");
    await user.clear(screen.getByLabelText("Nom affiché"));
    await user.type(screen.getByLabelText("Nom affiché"), "Mon CLI");
    await user.type(screen.getByLabelText("Commande"), "node");
    await user.click(screen.getByRole("button", { name: "Enregistrer l'agent" }));
    expect(await screen.findByText("Mon CLI")).toBeInTheDocument();
    expect(screen.getByText("mon-cli")).toBeInTheDocument();
  });

  it("refuse un import JSON invalide avec un message clair", { timeout: 30_000 }, async () => {
    const user = userEvent.setup();
    renderSection();
    await screen.findByText("Rovo Dev (démo)");
    await user.click(screen.getByRole("button", { name: "Ajouter un agent" }));
    await user.click(screen.getByRole("button", { name: "Importer JSON" }));
    const zone = screen.getByLabelText("Importer JSON");
    await user.click(within(zone.closest("div") as HTMLElement).getByRole("button", { name: "Importer et enregistrer" }));
    // Zone vide : bouton désactivé, aucune erreur affichée.
    expect(screen.queryByRole("alert")).toBeNull();
    await user.type(zone, "pas du json");
    await user.click(within(zone.closest("div") as HTMLElement).getByRole("button", { name: "Importer et enregistrer" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("JSON d'agent invalide"));
  });
});
