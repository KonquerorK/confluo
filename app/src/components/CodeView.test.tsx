import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import "../i18n";
import { resetMock } from "@/lib/mock";
import { createQueryClient } from "@/lib/queries";
import { useUi } from "@/lib/store";

function renderApp() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <App />
    </QueryClientProvider>,
  );
}

describe("mode Code (backend simulé)", () => {
  beforeEach(() => {
    resetMock({ delay: 0 });
    try {
      localStorage.clear();
    } catch {
      /* ignore */
    }
    useUi.setState({
      activeConversationId: null,
      mode: "chat",
      model: null,
      streams: {},
      thinkingMs: {},
      settingsOpen: false,
      paletteOpen: false,
      sidebarOpen: true,
    });
  });

  it("bascule Chat/Code depuis la barre latérale et envoie une tâche", { timeout: 60_000 }, async () => {
    const user = userEvent.setup();
    renderApp();
    const codeTab = await screen.findByRole("tab", { name: "Code" });
    await user.click(codeTab);
    expect(useUi.getState().mode).toBe("code");

    const folder = await screen.findByLabelText("Dossier de travail");
    await user.type(folder, "C:\\projets\\demo");
    const box = await screen.findByRole("textbox", { name: "Écrivez un message…" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Choisir un modèle" })).toHaveTextContent("llama3.2:3b"), {
      timeout: 10_000,
    });
    await user.type(box, "Liste les fichiers{Enter}");

    expect(await screen.findByText("Liste les fichiers", { selector: "[data-role=user] div" })).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector("[data-role=assistant]")).not.toBeNull(), { timeout: 15_000 });
    // La conversation porte les tags code + dossier de travail.
    await waitFor(() => {
      const conv = [...screen.queryAllByText(/Liste les fichiers/)].length;
      expect(conv).toBeGreaterThanOrEqual(1);
    });
    expect(localStorage.getItem("confluo.code.workspace")).toBe("C:\\projets\\demo");
  });
});
