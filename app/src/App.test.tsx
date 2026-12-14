import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "./App";
import "./i18n";
import { readableOn } from "./lib/appearance";
import { resetMock } from "./lib/mock";
import { createQueryClient } from "./lib/queries";
import { useUi } from "./lib/store";

function renderApp() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <App />
    </QueryClientProvider>,
  );
}

describe("application (backend simulé)", () => {
  beforeEach(() => {
    resetMock({ delay: 0 });
    useUi.setState({ activeConversationId: null, model: null, streams: {}, thinkingMs: {}, settingsOpen: false, paletteOpen: false });
  });

  it("envoie un message et affiche la réponse streamée", { timeout: 60_000 }, async () => {
    const user = userEvent.setup();
    renderApp();
    const box = await screen.findByRole("textbox", { name: "Écrivez un message…" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Choisir un modèle" })).toHaveTextContent("llama3.2:3b"), {
      timeout: 10_000,
    });
    await user.type(box, "Bonjour Confluo{Enter}");

    expect(await screen.findByText("Bonjour Confluo", { selector: "[data-role=user] div" })).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector("[data-role=assistant] table")).not.toBeNull(), { timeout: 15_000 });
    // Fin du flux + rafraîchissement depuis le backend : les actions apparaissent.
    await waitFor(() => expect(screen.getByRole("button", { name: "Régénérer" })).toBeInTheDocument(), {
      timeout: 15_000,
    });
    // Titre de la conversation dérivé du premier message, visible dans la barre latérale.
    await waitFor(() => expect(screen.getAllByText("Bonjour Confluo").length).toBeGreaterThanOrEqual(2), {
      timeout: 10_000,
    });
    // Bloc de réflexion replié après la fin du flux.
    expect(screen.getByRole("button", { name: /Réflexion/ })).toHaveAttribute("aria-expanded", "false");
  });

  it("applique l'apparence par défaut (sombre, accent Confluo)", async () => {
    renderApp();
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));
    expect(document.documentElement.style.getPropertyValue("--accent")).toBe("#f2622e");
    expect(document.documentElement.dataset.density).toBe("compact");
  });
});

describe("contraste de l'accent", () => {
  it("choisit un texte lisible", () => {
    expect(readableOn("#ffffff")).toBe("#000000");
    expect(readableOn("#101010")).toBe("#ffffff");
    expect(readableOn("pas-une-couleur")).toBe("#ffffff");
  });
});
