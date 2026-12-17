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

    const importZone = screen.getByLabelText("Importer un claude_desktop_config.json");
    await user.click(importZone);
    await user.paste('{"mcpServers":{"ghidra":{"command":"npx","args":["-y","ghidra-mcp"]}}}');
    await user.click(screen.getByRole("button", { name: "Importer" }));
    expect(await screen.findByText("ghidra")).toBeInTheDocument();
    expect(await screen.findByText("decompile")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Nom"), "ida");
    await user.selectOptions(screen.getByLabelText("Transport"), "http");
    await user.type(screen.getByLabelText("URL du serveur"), "http://127.0.0.1:13337/mcp");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(await screen.findByText("ida")).toBeInTheDocument();

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const deletes = screen.getAllByRole("button", { name: "Supprimer" });
    await user.click(deletes[0]!);
    await waitFor(() => expect(screen.queryByText("ghidra")).toBeNull());
    confirm.mockRestore();
  });
});
