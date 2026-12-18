import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import "../i18n";
import type { Checkpoint, TodoItem } from "@/lib/contract";
import { CodePanel, type CodeEditEntry, type CodePanelProps } from "./CodePanel";

const edits: CodeEditEntry[] = [
  {
    key: "e1",
    path: "src/a.ts",
    added: 2,
    removed: 1,
    diff: "@@ -1,1 +1,2 @@\n-ancien\n+nouveau\n+suite",
  },
  {
    key: "e2",
    path: "src/b.ts",
    added: 1,
    removed: 0,
    diff: "@@ -0,0 +1 @@\n+bonjour",
  },
];

const todos: TodoItem[] = [
  { content: "Lire le projet", status: "completed" },
  { content: "Corriger le bug", status: "in_progress" },
  { content: "Tester", status: "pending" },
];

const checkpoints: Checkpoint[] = [
  {
    id: "cp-1",
    conversationId: "c1",
    createdAt: "2026-12-18T10:00:00Z",
    label: "Avant modification de src/a.ts",
    files: [{ path: "src/a.ts", existed: true }],
  },
];

function props(patch: Partial<CodePanelProps> = {}): CodePanelProps {
  return {
    tab: "diff",
    onTab: () => {},
    onClose: () => {},
    context: <div data-testid="context-body">contexte</div>,
    files: <div data-testid="files-body">fichiers</div>,
    terminal: <div data-testid="terminal-body">terminal</div>,
    edits,
    todos,
    checkpoints,
    onRestore: () => {},
    ...patch,
  };
}

describe("CodePanel", () => {
  it("affiche les fichiers modifiés avec +N −M et le diff du fichier choisi", async () => {
    const user = userEvent.setup();
    render(<CodePanel {...props()} />);
    // Totaux dans l'onglet et le résumé.
    expect(screen.getAllByText("+3").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("−1").length).toBeGreaterThanOrEqual(1);
    // Premier fichier sélectionné par défaut : son diff est visible.
    expect(screen.getByText("-ancien")).toBeInTheDocument();
    expect(screen.getByText("+nouveau")).toBeInTheDocument();
    expect(screen.queryByText("+bonjour")).toBeNull();
    // Choix d'un autre fichier.
    await user.click(screen.getByRole("button", { name: /src\/b\.ts/ }));
    expect(await screen.findByText("+bonjour")).toBeInTheDocument();
    expect(screen.getByText("2 fichier(s) · +3 −1")).toBeInTheDocument();
  });

  it("affiche l'onglet Tâches avec progression et statuts", () => {
    render(<CodePanel {...props({ tab: "todos" })} />);
    expect(screen.getByText("1 sur 3 terminées")).toBeInTheDocument();
    expect(screen.getByText("Corriger le bug")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Tâches" })).toHaveAttribute("aria-valuenow", "33");
  });

  it("demande confirmation avant de restaurer un point de contrôle", async () => {
    const user = userEvent.setup();
    const onRestore = vi.fn();
    const { rerender } = render(<CodePanel {...props({ tab: "checkpoints", onRestore })} />);
    expect(screen.getByText("Avant modification de src/a.ts")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Revenir à ce point" }));
    expect(onRestore).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Confirmer la restauration" }));
    expect(onRestore).toHaveBeenCalledWith("cp-1");
    rerender(
      <CodePanel
        {...props({ tab: "checkpoints", onRestore, restoredId: "cp-1" })}
      />,
    );
    expect(screen.getByText("Fichiers restaurés")).toBeInTheDocument();
  });

  it("change d'onglet et rend le contenu de contexte", async () => {
    const user = userEvent.setup();
    const onTab = vi.fn();
    const { rerender } = render(<CodePanel {...props({ tab: "context", onTab })} />);
    expect(screen.getByTestId("context-body")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /Contexte/ }));
    expect(onTab).toHaveBeenCalledWith("context");
    rerender(<CodePanel {...props({ tab: "diff", onTab })} />);
    expect(screen.queryByTestId("context-body")).toBeNull();
    expect(screen.getAllByText("src/a.ts").length).toBeGreaterThanOrEqual(1);
  });

  it("affiche un état vide explicite", () => {
    render(<CodePanel {...props({ tab: "diff", edits: [] })} />);
    expect(screen.getByText(/Aucune modification pour l'instant/)).toBeInTheDocument();
  });

  it("envoie un commentaire de ligne à l'agent", async () => {
    const user = userEvent.setup();
    const onComment = vi.fn();
    render(<CodePanel {...props({ tab: "diff", onComment })} />);
    await user.click(screen.getByRole("button", { name: /Commenter la ligne 2/ }));
    const box = screen.getByRole("textbox", { name: "Décrivez la modification souhaitée sur cette ligne…" });
    await user.type(box, "Utilise un nom plus clair");
    await user.click(screen.getByRole("button", { name: "Envoyer le commentaire" }));
    expect(onComment).toHaveBeenCalledWith({
      path: "src/a.ts",
      line: 2,
      text: "+suite",
      body: "Utilise un nom plus clair",
    });
    expect(screen.getByText("Utilise un nom plus clair")).toBeInTheDocument();
  });

  it("propose les volets Fichiers et Terminal et applique la largeur demandée", async () => {
    const user = userEvent.setup();
    const onTab = vi.fn();
    const { rerender } = render(<CodePanel {...props({ tab: "files", onTab, width: 420 })} />);
    expect(screen.getByTestId("files-body")).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Panneau du mode Code" })).toHaveStyle({ width: "420px" });
    expect(screen.getByRole("tab", { name: "Fichiers" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Terminal" }));
    expect(onTab).toHaveBeenCalledWith("terminal");
    rerender(<CodePanel {...props({ tab: "terminal", onTab, width: 420 })} />);
    expect(screen.getByTestId("terminal-body")).toBeInTheDocument();
    expect(screen.queryByTestId("files-body")).toBeNull();
  });
});
