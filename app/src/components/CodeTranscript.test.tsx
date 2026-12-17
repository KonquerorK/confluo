import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import "../i18n";
import type { MessageNode } from "@/lib/contract";
import { buildCodeItems, CodeTranscript, writtenLines } from "./CodeTranscript";

function node(patch: Partial<MessageNode> & Pick<MessageNode, "id" | "role">): MessageNode {
  return {
    parentId: null,
    content: [],
    model: null,
    status: "complete",
    error: null,
    usage: null,
    createdAt: "2026-12-17T10:00:00Z",
    ...patch,
  };
}

const history: MessageNode[] = [
  node({ id: "u1", role: "user", content: [{ type: "text", text: "Corrige le bug" }] }),
  node({
    id: "a1",
    role: "assistant",
    content: [
      { type: "thinking", text: "Je regarde le fichier" },
      { type: "tool_use", id: "t1", name: "read_file", input: { path: "src/main.ts" } },
    ],
  }),
  node({
    id: "tl1",
    role: "tool",
    parentId: "a1",
    content: [{ type: "tool_result", tool_use_id: "t1", content: "ligne 1\nligne 2", is_error: false }],
  }),
  node({
    id: "a2",
    role: "assistant",
    parentId: "tl1",
    content: [{ type: "tool_use", id: "t2", name: "write_file", input: { path: "src/main.ts", content: "a\nb\nc" } }],
  }),
  node({
    id: "tl2",
    role: "tool",
    parentId: "a2",
    content: [{ type: "tool_result", tool_use_id: "t2", content: "Écrit 5 octets", is_error: false }],
  }),
  node({
    id: "a3",
    role: "assistant",
    parentId: "tl2",
    content: [
      { type: "thinking", text: "C'est clair" },
      { type: "text", text: "C'est corrigé." },
    ],
    usage: { input_tokens: 10, output_tokens: 20 },
  }),
];

describe("buildCodeItems", () => {
  it("regroupe les appels d'outils consécutifs et rattache leurs résultats", () => {
    const items = buildCodeItems(history, false);
    expect(items.map((i) => i.kind)).toEqual(["user", "thinking", "steps", "thinking", "text"]);
    const steps = items.find((i) => i.kind === "steps");
    if (!steps || steps.kind !== "steps") throw new Error("étapes attendues");
    expect(steps.live).toBe(false);
    expect(steps.steps).toHaveLength(2);
    expect(steps.steps[0]!.result?.content).toBe("ligne 1\nligne 2");
    expect(steps.steps[1]!.name).toBe("write_file");
    expect(writtenLines(steps.steps[1]!.input)).toBe(3);
  });

  it("marque les étapes sans résultat comme en cours pendant l'activité", () => {
    const live = [
      ...history.slice(0, 2),
      node({
        id: "a9",
        role: "assistant",
        status: "streaming",
        content: [{ type: "tool_use", id: "t9", name: "run_command", input: { command: "npm test" } }],
      }),
    ];
    const items = buildCodeItems(live, true);
    const steps = items.find((i) => i.kind === "steps");
    if (!steps || steps.kind !== "steps") throw new Error("étapes attendues");
    expect(steps.live).toBe(true);
    expect(steps.steps.at(-1)!.result).toBeUndefined();
  });
});

describe("CodeTranscript", () => {
  it("affiche le fil (bulle utilisateur, étapes repliables, réponse finale)", async () => {
    const user = userEvent.setup();
    render(<CodeTranscript nodes={history} busy={false} thinkingMs={{}} />);

    // Demande utilisateur dans une bulle à droite.
    expect(screen.getByText("Corrige le bug", { selector: "[data-role=user] div" })).toBeInTheDocument();
    // Réponse finale.
    expect(screen.getByText("C'est corrigé.", { selector: "[data-role=assistant] p" })).toBeInTheDocument();
    // Réflexions repliées (deux blocs) ; leur contenu reste masqué.
    expect(screen.getAllByRole("button", { name: /Réflexion/ })).toHaveLength(2);
    expect(screen.queryByText("Je regarde le fichier")).toBeNull();
    expect(screen.queryByText("C'est clair")).toBeNull();

    // Les étapes sont repliées une fois terminées ; un clic les déplie.
    const group = screen.getByRole("button", { name: /2 étapes/ });
    expect(group).toHaveAttribute("aria-expanded", "false");
    await user.click(group);
    expect(group).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Lecture")).toBeInTheDocument();
    expect(screen.getByText("Écriture")).toBeInTheDocument();
    expect(screen.getByText("+3 lignes")).toBeInTheDocument();
    expect(screen.getAllByText("src/main.ts")).toHaveLength(2);

    // Détails d'une étape : entrée et résultat.
    const details = screen.getAllByRole("button", { name: "Détails de l'étape" });
    await user.click(details[0]!);
    expect(screen.getByText(/ligne 1\s+ligne 2/)).toBeInTheDocument();
  });

  it("affiche la réflexion ouverte et l'indicateur d'activité pendant le flux", () => {
    const running: MessageNode[] = [
      history[0]!,
      node({
        id: "a-live",
        role: "assistant",
        status: "streaming",
        content: [{ type: "thinking", text: "Analyse du projet…" }],
      }),
    ];
    render(<CodeTranscript nodes={running} busy thinkingMs={{}} liveTokens={120} />);
    expect(screen.getByRole("button", { name: /Réflexion/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Analyse du projet…")).toBeInTheDocument();
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Traitement en cours");
    expect(status).toHaveTextContent("120 jetons");
  });
});
