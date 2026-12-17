import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import "../../i18n";
import { resetMock } from "@/lib/mock";
import { createQueryClient } from "@/lib/queries";
import { IntegrationsTab } from "./IntegrationsTab";

function renderTab() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <IntegrationsTab />
    </QueryClientProvider>,
  );
}

describe("IntegrationsTab", () => {
  beforeEach(() => {
    resetMock({ delay: 0 });
    localStorage.clear();
  });

  it("filtre par recherche et par catégorie", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    renderTab();
    expect(await screen.findByText("free-pi-cli")).toBeInTheDocument();
    expect(screen.getByText("Rovo Dev")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Agents CLI" }));
    expect(screen.getByText("free-pi-cli")).toBeInTheDocument();
    expect(screen.queryByText("Rovo Dev")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Toutes" }));
    await user.type(screen.getByLabelText("Rechercher un client ou un fournisseur…"), "claw");
    expect(screen.getByText("Claw Code")).toBeInTheDocument();
    expect(screen.queryByText("free-pi-cli")).not.toBeInTheDocument();
  });

  it("configure puis teste un client CLI", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    renderTab();
    const heading = await screen.findByRole("heading", { name: /free-pi-cli/ });
    const card = heading.closest("section");
    if (!card) throw new Error("carte free-pi-cli absente");
    await user.click(within(card).getByRole("button", { name: /Configurer automatiquement/ }));
    expect(await within(card).findByText("Configuration écrite.")).toBeInTheDocument();

    await user.click(within(card).getByRole("button", { name: "Tester" }));
    expect(await within(card).findByText("Intégration opérationnelle")).toBeInTheDocument();
    expect(within(card).getByText("Fournisseur « confluo » présent")).toBeInTheDocument();
  });

  it("teste l'API locale depuis une carte client", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    renderTab();
    const heading = await screen.findByRole("heading", { name: /Claw Code/ });
    const card = heading.closest("section");
    if (!card) throw new Error("carte Claw absente");
    await user.click(within(card).getByRole("button", { name: "Tester" }));
    expect(await within(card).findByText(/API joignable · 3 modèles/)).toBeInTheDocument();
  });

  it("ajoute puis supprime un fournisseur personnalisé", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole("button", { name: /Fournisseur personnalisé/ }));
    await user.type(screen.getByLabelText("Nom"), "Mon fournisseur");
    await user.type(screen.getByLabelText("URL de base"), "https://api.exemple.fr/v1");
    await user.type(screen.getByLabelText("Modèle par défaut"), "modele-1");
    await user.click(screen.getByRole("button", { name: /Ajouter le fournisseur/ }));
    expect(await screen.findByText("Mon fournisseur")).toBeInTheDocument();
    expect(screen.getByText(/Fournisseur personnalisé · URL https:\/\/api\.exemple\.fr\/v1/)).toBeInTheDocument();
    expect(localStorage.getItem("confluo.customIntegrations")).toContain("Mon fournisseur");

    const heading = screen.getByRole("heading", { name: /Mon fournisseur/ });
    const card = heading.closest("section");
    if (!card) throw new Error("carte personnalisée absente");
    await user.click(within(card).getByRole("button", { name: /Supprimer/ }));
    await waitFor(() => expect(screen.queryByText("Mon fournisseur")).not.toBeInTheDocument());
  });
});
