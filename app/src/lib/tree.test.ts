import { describe, expect, it } from "vitest";
import type { MessageNode } from "./contract";
import {
  activePath,
  buildIndex,
  deepestLeaf,
  defaultLeaf,
  pathTo,
  siblingPosition,
  switchSibling,
} from "./tree";

let clock = 0;
function node(id: string, parentId: string | null, role: MessageNode["role"] = "user"): MessageNode {
  clock += 1;
  return {
    id,
    parentId,
    role,
    content: [{ type: "text", text: id }],
    model: role === "assistant" ? "demo/m" : null,
    status: "complete",
    error: null,
    usage: null,
    createdAt: new Date(1_700_000_000_000 + clock * 1000).toISOString(),
  };
}

// u1 ─ a1 ─ u2 ─ a2
//    └ a1b ─ u3
//    └ a1c
const msgs = [
  node("u1", null),
  node("a1", "u1", "assistant"),
  node("u2", "a1"),
  node("a2", "u2", "assistant"),
  node("a1b", "u1", "assistant"),
  node("u3", "a1b"),
  node("a1c", "u1", "assistant"),
];

describe("arbre de messages", () => {
  const index = buildIndex(msgs);

  it("reconstruit le chemin racine → feuille", () => {
    expect(pathTo(index, "a2").map((m) => m.id)).toEqual(["u1", "a1", "u2", "a2"]);
  });

  it("suit la branche active", () => {
    expect(activePath(msgs, "u3").map((m) => m.id)).toEqual(["u1", "a1b", "u3"]);
  });

  it("utilise la branche la plus récente si la feuille active est absente", () => {
    expect(defaultLeaf(index)).toBe("a1c");
    expect(activePath(msgs, "inconnu").map((m) => m.id)).toEqual(["u1", "a1c"]);
    expect(activePath(msgs, null).map((m) => m.id)).toEqual(["u1", "a1c"]);
  });

  it("calcule la position parmi les frères", () => {
    expect(siblingPosition(index, "a1")).toEqual({ index: 0, count: 3 });
    expect(siblingPosition(index, "a1b")).toEqual({ index: 1, count: 3 });
    expect(siblingPosition(index, "u1")).toEqual({ index: 0, count: 1 });
  });

  it("navigue entre frères vers la feuille la plus profonde", () => {
    expect(switchSibling(index, "a1", 1)).toBe("u3");
    expect(switchSibling(index, "a1b", 1)).toBe("a1c");
    expect(switchSibling(index, "a1b", -1)).toBe("a2");
    expect(switchSibling(index, "a1", -1)).toBeNull();
    expect(switchSibling(index, "a1c", 1)).toBeNull();
  });

  it("descend jusqu'à la feuille la plus récente", () => {
    expect(deepestLeaf(index, "u1")).toBe("a1c");
    expect(deepestLeaf(index, "a1")).toBe("a2");
  });

  it("résiste aux cycles et aux parents manquants", () => {
    const a = node("x", "y");
    const b = node("y", "x");
    const cyc = buildIndex([a, b]);
    expect(pathTo(cyc, "x").length).toBeLessThanOrEqual(2);
    const orphan = buildIndex([node("o", "absent")]);
    expect(defaultLeaf(orphan)).toBe("o");
  });
});
