import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n";
import { api } from "@/lib/api";
import type { ApprovalLevel } from "@/lib/contract";
import { resetMock } from "@/lib/mock";
import { createQueryClient } from "@/lib/queries";
import { CodeContextPanel } from "./CodeContextPanel";

function Harness({
  onAdd,
  onRemove,
  onLevel,
}: {
  onAdd: (p: string) => void;
  onRemove: (p: string) => void;
  onLevel: (l: ApprovalLevel) => void;
}) {
  const [level, setLevel] = useState<ApprovalLevel>("manual");
  return (
    <CodeContextPanel
      workspace={"C:\\projet"}
      files={["src/lib.rs", "absent.txt"]}
      onAddFile={onAdd}
      onRemoveFile={onRemove}
      modelLabel="Qwen3 8B"
      conversationTokens={1000}
      maxTokens={128_000}
      approvalLevel={level}
      onApprovalLevel={(l) => {
        setLevel(l);
        onLevel(l);
      }}
      onClose={() => {}}
    />
  );
}

function renderPanel(onAdd = vi.fn(), onRemove = vi.fn(), onLevel = vi.fn()) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <Harness onAdd={onAdd} onRemove={onRemove} onLevel={onLevel} />
    </QueryClientProvider>,
  );
}

describe("CodeContextPanel", () => {
  beforeEach(() => resetMock({ delay: 0 }));

  it("affiche dossier, branche, instructions, fichiers, fenêtre et MCP", { timeout: 20_000 }, async () => {
    await api.mcpSaveServer({
      name: "ghidra",
      type: "stdio",
      command: "npx",
      args: ["-y", "ghidra-mcp"],
      enabled: true,
    });
    renderPanel();
    expect(await screen.findByText("feat/v2-lots")).toBeInTheDocument();
    expect(screen.getByText("C:\\projet")).toBeInTheDocument();
    expect(await screen.findByText("AGENTS.md")).toBeInTheDocument();
    expect(screen.getByText("src/lib.rs")).toBeInTheDocument();
    expect(screen.getByText("introuvable")).toBeInTheDocument();
    expect(screen.getByText("Qwen3 8B")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Fenêtre de contexte" })).toBeInTheDocument();
    expect(screen.getByText(/128k/)).toBeInTheDocument();
    expect(await screen.findByText("ghidra")).toBeInTheDocument();
    expect(screen.getByText("decompile")).toBeInTheDocument();
  });

  it("ajoute, retire un fichier et change de niveau d'autorisation", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn();
    const onRemove = vi.fn();
    const onLevel = vi.fn();
    renderPanel(onAdd, onRemove, onLevel);
    await screen.findByText("AGENTS.md");

    await user.type(screen.getByLabelText("Chemin relatif, ex. src/lib.rs"), "src/main.rs");
    await user.click(screen.getByRole("button", { name: "Inclure ce fichier" }));
    expect(onAdd).toHaveBeenCalledWith("src/main.rs");

    await user.click(screen.getByRole("button", { name: "Retirer src/lib.rs" }));
    expect(onRemove).toHaveBeenCalledWith("src/lib.rs");

    await user.click(screen.getByRole("button", { name: "Plan" }));
    expect(onLevel).toHaveBeenCalledWith("plan");
    expect(screen.getByRole("button", { name: "Plan" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Aucune écriture ni commande/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Accepter les modifs" }));
    expect(onLevel).toHaveBeenCalledWith("acceptEdits");
    expect(screen.getByText(/Écriture libre dans le dossier/)).toBeInTheDocument();
  });

  it("demande confirmation avant d'activer le mode Bypass", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    const onLevel = vi.fn();
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    renderPanel(vi.fn(), vi.fn(), onLevel);
    await screen.findByText("AGENTS.md");

    await user.click(screen.getByRole("button", { name: "Bypass" }));
    expect(confirm).toHaveBeenCalled();
    expect(onLevel).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Bypass" })).toHaveAttribute("aria-pressed", "false");

    confirm.mockReturnValueOnce(true);
    await user.click(screen.getByRole("button", { name: "Bypass" }));
    expect(onLevel).toHaveBeenCalledWith("bypass");
    expect(screen.getByRole("button", { name: "Bypass" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Tout est autorisé sans demande/)).toBeInTheDocument();
    confirm.mockRestore();
  });
});
