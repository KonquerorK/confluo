import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import "../i18n";
import type { MessageNode } from "@/lib/contract";
import { terminalCommands, CodeTerminalPanel } from "./CodeTerminalPanel";

function msg(patch: Pick<MessageNode, "id" | "role" | "content">): MessageNode {
  return {
    parentId: null,
    model: null,
    status: "complete",
    error: null,
    usage: null,
    createdAt: "2026-12-18T10:00:00Z",
    ...patch,
  };
}

const nodes: MessageNode[] = [
  msg({
    id: "a1",
    role: "assistant",
    content: [
      { type: "tool_use", id: "t1", name: "run_command", input: { command: "npm test" } },
      { type: "tool_use", id: "t2", name: "run_command", input: { command: "npm run build" } },
      { type: "tool_use", id: "t3", name: "read_file", input: { path: "README.md" } },
    ],
  }),
  msg({
    id: "r1",
    role: "tool",
    content: [
      { type: "tool_result", tool_use_id: "t1", content: "3 tests passés", is_error: false },
      { type: "tool_result", tool_use_id: "t2", content: "erreur de compilation", is_error: true },
    ],
  }),
];

describe("CodeTerminalPanel", () => {
  it("extrait les commandes run_command avec leur sortie et leur statut", () => {
    const cmds = terminalCommands(nodes);
    expect(cmds).toHaveLength(2);
    expect(cmds[0]).toMatchObject({ command: "npm test", output: "3 tests passés", isError: false });
    expect(cmds[1]).toMatchObject({ command: "npm run build", isError: true });
  });

  it("affiche les commandes, la sortie et les états", () => {
    render(<CodeTerminalPanel nodes={nodes} />);
    expect(screen.getByText("npm test")).toBeInTheDocument();
    expect(screen.getByText("3 tests passés")).toBeInTheDocument();
    expect(screen.getByText("erreur de compilation")).toBeInTheDocument();
    expect(screen.getByLabelText("Commande réussie")).toBeInTheDocument();
    expect(screen.getByLabelText("Commande en échec")).toBeInTheDocument();
  });

  it("affiche un état vide sans commande", () => {
    render(<CodeTerminalPanel nodes={[]} />);
    expect(screen.getByText("Aucune commande exécutée dans cette session.")).toBeInTheDocument();
  });
});
