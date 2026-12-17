import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { resetMock } from "@/lib/mock";
import { McpTab, parseArgs, parseEnv, parseHeaders } from "./McpTab";

describe("McpTab", () => {
  beforeEach(() => resetMock({ delay: 0 }));

  it("analyse les saisies (arguments, variables, en-têtes)", () => {
    expect(parseArgs(" -y\n\n ghidra-mcp \n")).toEqual(["-y", "ghidra-mcp"]);
    expect(parseEnv("GHIDRA_HOME=C:\\ghidra\nURL=http://x?a=b")).toEqual({
      GHIDRA_HOME: "C:\\ghidra",
      URL: "http://x?a=b",
    });
    expect(parseHeaders("Authorization: Bearer x\nX-Test: 1")).toEqual({
      Authorization: "Bearer x",
      "X-Test": "1",
    });
  });

  it("importe un claude_desktop_config.json puis ajoute et supprime un serveur", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    render(<McpTab />);
    expect(await screen.findByText("Aucun serveur MCP configuré.")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Ajout manuel" }));
    const importZone = screen.getByLabelText("Importer un claude_desktop_config.json");
    await user.click(importZone);
    await user.paste('{"mcpServers":{"ghidra":{"command":"npx","args":["-y","ghidra-mcp"]}}}');
    await user.click(screen.getByRole("button", { name: "Importer" }));
    expect(await screen.findByText("Serveurs importés et connectés.")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Installés/ }));
    expect(await screen.findByText("ghidra")).toBeInTheDocument();
    // Outils repliés puis dépliés.
    await user.click(screen.getByRole("button", { name: /1 outil/ }));
    expect(await screen.findByText("decompile")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Ajout manuel" }));
    await user.type(screen.getByLabelText("Nom"), "ida");
    await user.selectOptions(screen.getByLabelText("Transport"), "http");
    await user.type(screen.getByLabelText("URL du serveur"), "http://127.0.0.1:13337/mcp");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await user.click(screen.getByRole("tab", { name: /Installés/ }));
    expect(await screen.findByText("ida")).toBeInTheDocument();

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const deletes = screen.getAllByRole("button", { name: "Supprimer" });
    await user.click(deletes[0]!);
    await waitFor(() => expect(screen.queryByText("ghidra")).toBeNull());
    confirm.mockRestore();
  });

  it("installe un serveur du catalogue après validation du champ requis", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    render(<McpTab />);
    await user.click(screen.getByRole("tab", { name: "Catalogue" }));
    expect(await screen.findByText("Système de fichiers")).toBeInTheDocument();
    const [firstInstall] = screen.getAllByRole("button", { name: /Installer/ });
    if (!firstInstall) throw new Error("bouton Installer absent");
    await user.click(firstInstall);
    expect(await screen.findByRole("alert")).toHaveTextContent("Dossier autorisé");

    await user.type(screen.getByLabelText("Dossier autorisé"), "C:\\Temp");
    await user.click(firstInstall);
    expect(await screen.findByText("filesystem")).toBeInTheDocument();
    expect(await screen.findByText(/Connexion réussie/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Tester/ }));
    expect(await screen.findByText(/Connexion réussie/)).toBeInTheDocument();
  });

  it("remplit le formulaire avec l'exemple prêt à l'emploi", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    render(<McpTab />);
    await user.click(screen.getByRole("tab", { name: "Ajout manuel" }));
    await user.click(screen.getByRole("button", { name: "Remplir le formulaire" }));
    expect(screen.getByLabelText("Nom")).toHaveValue("fichiers");
    expect(screen.getByLabelText("Commande")).toHaveValue("npx");
    expect((screen.getByLabelText("Arguments") as HTMLTextAreaElement).value).toContain(
      "@modelcontextprotocol/server-filesystem",
    );
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(await screen.findByText(/Serveur « fichiers » enregistré/)).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /Installés/ }));
    expect(await screen.findByText("fichiers")).toBeInTheDocument();
  });
});
