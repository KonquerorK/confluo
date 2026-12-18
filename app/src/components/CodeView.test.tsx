import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import "../i18n";
import { api } from "@/lib/api";
import { mockEmit, resetMock } from "@/lib/mock";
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
      chatConversationId: null,
      codeConversationId: null,
      mode: "chat",
      model: null,
      chatModel: null,
      codeModel: null,
      streams: {},
      thinkingMs: {},
      codeRunning: {},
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

  it("affiche les corrections en file et refuse un outil avec un motif", { timeout: 60_000 }, async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole("tab", { name: "Code" }));
    const folder = await screen.findByLabelText("Dossier de travail");
    await user.type(folder, "C:\\projets\\demo");
    const box = await screen.findByRole("textbox", { name: "Écrivez un message…" });
    await waitFor(
      () => expect(screen.getByRole("button", { name: "Choisir un modèle" })).toHaveTextContent("llama3.2:3b"),
      { timeout: 10_000 },
    );
    await user.type(box, "Explique le projet{Enter}");
    await waitFor(() => expect(useUi.getState().activeConversationId).not.toBeNull(), { timeout: 15_000 });
    const conversationId = useUi.getState().activeConversationId!;

    // File d'orientation : la correction en attente est affichée puis retirée.
    mockEmit("code:event", {
      kind: "queue",
      conversationId,
      pending: ["plutôt dans src/"],
    });
    expect(await screen.findByText("plutôt dans src/")).toBeInTheDocument();
    mockEmit("code:event", { kind: "queue", conversationId, pending: [] });
    await waitFor(() => expect(screen.queryByText("plutôt dans src/")).toBeNull());

    // Approbation : le refus transmet le motif au backend.
    const spy = vi.spyOn(api, "codeApprove").mockResolvedValue(null);
    mockEmit("code:approval", {
      requestId: "req-1",
      conversationId,
      tool: "write_file",
      summary: "Écrire src/app.ts (120 octets)",
    });
    const reason = await screen.findByLabelText("Motif du refus (optionnel)");
    await user.type(reason, "pas ce fichier");
    await user.click(screen.getByRole("button", { name: "Refuser" }));
    await waitFor(() => expect(spy).toHaveBeenCalledWith("req-1", "deny", "pas ce fichier"));
    spy.mockRestore();
  });

  it("affiche diff, tâches et points de contrôle venus des événements du mode Code", { timeout: 60_000 }, async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole("tab", { name: "Code" }));
    const folder = await screen.findByLabelText("Dossier de travail");
    await user.type(folder, "C:\\projets\\demo");
    const box = await screen.findByRole("textbox", { name: "Écrivez un message…" });
    await waitFor(
      () => expect(screen.getByRole("button", { name: "Choisir un modèle" })).toHaveTextContent("llama3.2:3b"),
      { timeout: 10_000 },
    );
    await user.type(box, "Modifie le fichier{Enter}");
    await waitFor(() => expect(useUi.getState().activeConversationId).not.toBeNull(), { timeout: 15_000 });
    const conversationId = useUi.getState().activeConversationId!;

    // Édition en direct : badge dans l'en-tête puis vue diff.
    mockEmit("code:event", {
      kind: "edit",
      conversationId,
      messageId: "m1",
      path: "src/app.ts",
      added: 2,
      removed: 1,
      diff: "@@ -1,1 +1,2 @@\n-ancien\n+nouveau\n+suite",
    });
    const badge = await screen.findByRole("button", { name: "Voir le diff (2 ajoutées, 1 retirées)" });
    await user.click(badge);
    expect(await screen.findByText("+nouveau")).toBeInTheDocument();
    expect(screen.getByText("-ancien")).toBeInTheDocument();

    // Tâches du plan de travail.
    mockEmit("code:event", {
      kind: "todos",
      conversationId,
      messageId: "m1",
      todos: [
        { content: "Analyser le dépôt", status: "completed" },
        { content: "Écrire le correctif", status: "in_progress" },
      ],
    });
    await user.click(screen.getByRole("tab", { name: /Tâches/ }));
    expect(await screen.findByText("Écrire le correctif")).toBeInTheDocument();
    expect(screen.getByText("1 sur 2 terminées")).toBeInTheDocument();

    // Point de contrôle : restauration confirmée.
    mockEmit("code:event", {
      kind: "checkpoint",
      conversationId,
      checkpoint: {
        id: "cp-demo-1",
        conversationId,
        createdAt: "2026-12-18T10:00:00Z",
        label: "Avant modification de src/app.ts",
        files: [{ path: "src/app.ts", existed: true }],
      },
    });
    await user.click(screen.getByRole("tab", { name: /Points/ }));
    expect(await screen.findByText("Avant modification de src/app.ts")).toBeInTheDocument();
    const restoreSpy = vi.spyOn(api, "codeRestore").mockResolvedValue({
      id: "cp-demo-1",
      conversationId,
      createdAt: "2026-12-18T10:00:00Z",
      label: "Avant modification de src/app.ts",
      files: [{ path: "src/app.ts", existed: true }],
    });
    await user.click(screen.getByRole("button", { name: "Revenir à ce point" }));
    await user.click(screen.getByRole("button", { name: "Confirmer la restauration" }));
    await waitFor(() =>
      expect(restoreSpy).toHaveBeenCalledWith(conversationId, "cp-demo-1", "C:\\projets\\demo"),
    );
    restoreSpy.mockRestore();
  });

  it("choisit un fournisseur d'agent (ACP) comme moteur du mode Code", { timeout: 60_000 }, async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole("tab", { name: "Code" }));
    const folder = await screen.findByLabelText("Dossier de travail");
    await user.type(folder, "C:\\projets\\demo");
    // Le sélecteur de moteur propose les agents configurés.
    const picker = await screen.findByRole("button", { name: "Choisir le moteur (agent ou modèle)" });
    await user.click(picker);
    await user.click(await screen.findByRole("option", { name: /Rovo Dev \(démo\)/ }));
    expect(await screen.findByText("Agent · Rovo Dev (démo)")).toBeInTheDocument();
    // Le sélecteur de modèle est remplacé par la pastille d'agent.
    expect(screen.queryByRole("button", { name: "Choisir un modèle" })).toBeNull();

    // Envoi : l'identifiant de l'agent est transmis au backend.
    const detailSpy = vi.spyOn(api, "codeSend").mockResolvedValue({ userMessage: null, queued: false });
    const box = await screen.findByRole("textbox", { name: "Écrivez un message…" });
    await user.type(box, "Lance l'agent{Enter}");
    await waitFor(() => expect(detailSpy).toHaveBeenCalled());
    expect(detailSpy.mock.calls[0]![0]).toMatchObject({ agentId: "rovodev", text: "Lance l'agent" });
    detailSpy.mockRestore();
  });

  it("envoie un commentaire de diff à l'agent", { timeout: 60_000 }, async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole("tab", { name: "Code" }));
    const folder = await screen.findByLabelText("Dossier de travail");
    await user.type(folder, "C:\\projets\\demo");
    const box = await screen.findByRole("textbox", { name: "Écrivez un message…" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Choisir un modèle" })).toHaveTextContent("llama3.2:3b"), {
      timeout: 10_000,
    });
    await user.type(box, "Modifie le fichier{Enter}");
    await waitFor(() => expect(useUi.getState().activeConversationId).not.toBeNull(), { timeout: 15_000 });
    const conversationId = useUi.getState().activeConversationId!;
    mockEmit("code:event", {
      kind: "edit",
      conversationId,
      messageId: "m1",
      path: "src/app.ts",
      added: 2,
      removed: 1,
      diff: "@@ -1,1 +1,2 @@\n-ancien\n+nouveau\n+suite",
    });
    await user.click(await screen.findByRole("button", { name: "Voir le diff (2 ajoutées, 1 retirées)" }));
    await user.click(await screen.findByRole("button", { name: /Commenter la ligne 2/ }));
    await user.type(
      screen.getByRole("textbox", { name: "Décrivez la modification souhaitée sur cette ligne…" }),
      "Renomme la variable",
    );
    const sendSpy = vi.spyOn(api, "codeSend").mockResolvedValue({ userMessage: null, queued: false });
    await user.click(screen.getByRole("button", { name: "Envoyer le commentaire" }));
    await waitFor(() => expect(sendSpy).toHaveBeenCalled());
    expect(sendSpy.mock.calls[0]![0]).toMatchObject({
      conversationId,
      text: expect.stringContaining("Commentaire sur src/app.ts ligne 2"),
    });
    expect(sendSpy.mock.calls[0]![0].text).toContain("Renomme la variable");
    sendSpy.mockRestore();
  });

  it("redimensionne le volet latéral au clavier et mémorise la largeur", { timeout: 60_000 }, async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole("tab", { name: "Code" }));
    const sep = await screen.findByRole("separator", { name: "Redimensionner le panneau" });
    const panel = document.querySelector("[data-code-panel]") as HTMLElement;
    expect(panel.style.width).toBe("320px");
    sep.focus();
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(panel.style.width).toBe("352px");
    expect(localStorage.getItem("confluo.code.panelWidth")).toBe("352");
    await user.keyboard("{ArrowRight}");
    expect(panel.style.width).toBe("336px");
  });

  it("signale une session en cours dans la barre latérale puis l'efface à la fin", { timeout: 60_000 }, async () => {
    resetMock({ delay: 120 });
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole("tab", { name: "Code" }));
    const folder = await screen.findByLabelText("Dossier de travail");
    await user.type(folder, "C:\\projets\\demo");
    const box = await screen.findByRole("textbox", { name: "Écrivez un message…" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Choisir un modèle" })).toHaveTextContent("llama3.2:3b"), {
      timeout: 10_000,
    });
    await user.type(box, "Session longue{Enter}");
    expect(
      await screen.findByRole("status", { name: "Session en cours d'exécution" }, { timeout: 5000 }),
    ).toBeInTheDocument();
    await waitFor(
      () => expect(screen.queryByRole("status", { name: "Session en cours d'exécution" })).toBeNull(),
      { timeout: 20_000 },
    );
  });
});
