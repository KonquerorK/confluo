import { describe, expect, it } from "vitest";
import type { MessageNode } from "./contract";
import { CONTEXT_CATEGORIES, contextUsage, FALLBACK_CONTEXT, formatPercent, formatTokens } from "./context";

function node(partial: Partial<MessageNode> & Pick<MessageNode, "role" | "content">): MessageNode {
  return {
    id: Math.random().toString(36).slice(2),
    parentId: null,
    model: null,
    status: "complete",
    error: null,
    usage: null,
    createdAt: "2026-01-01T00:00:00Z",
    ...partial,
  };
}

const sum = (r: Record<string, number>) => CONTEXT_CATEGORIES.reduce((s, c) => s + (r[c] ?? 0), 0);

describe("contextUsage", () => {
  it("estime par catégorie et met la réflexion de côté", () => {
    const path = [
      node({ role: "user", content: [{ type: "text", text: "x".repeat(400) }] }),
      node({
        role: "assistant",
        content: [
          { type: "thinking", text: "y".repeat(80) },
          { type: "text", text: "z".repeat(40) },
          { type: "tool_use", id: "t1", name: "search", input: { q: "a" } },
        ],
      }),
      node({ role: "tool", content: [{ type: "tool_result", tool_use_id: "t1", content: "r".repeat(20), is_error: false }] }),
    ];
    const u = contextUsage(path, 1000);
    expect(u.tokens.user).toBe(104);
    expect(u.tokens.assistant).toBe(14);
    expect(u.tokens.tools).toBeGreaterThan(5);
    expect(u.deferredThinking).toBe(20);
    expect(u.used).toBe(sum(u.tokens));
    expect(u.measured).toBe(false);
    expect(u.maxKnown).toBe(true);
  });

  it("se recale sur la mesure du provider", () => {
    const path = [
      node({ role: "user", content: [{ type: "text", text: "x".repeat(40) }] }),
      node({ role: "assistant", content: [{ type: "text", text: "y".repeat(40) }], usage: { input_tokens: 500, output_tokens: 10 } }),
    ];
    const u = contextUsage(path, null);
    expect(u.measured).toBe(true);
    expect(u.used).toBe(500 + 14);
    expect(sum(u.tokens)).toBe(u.used);
    expect(u.max).toBe(FALLBACK_CONTEXT);
    expect(u.maxKnown).toBe(false);
  });

  it("gère une conversation vide", () => {
    const u = contextUsage([], 8192);
    expect(u.used).toBe(0);
    expect(u.max).toBe(8192);
  });
});

describe("format", () => {
  it("formate jetons et pourcentages", () => {
    expect(formatTokens(842, "fr")).toBe("842");
    expect(formatTokens(100_600, "fr")).toBe("100,6k");
    expect(formatTokens(1_000_000, "en")).toBe("1M");
    expect(formatPercent(100_600, 1_000_000, "en")).toBe("10%");
    expect(formatPercent(2_000, 1_000_000, "en")).toBe("0.2%");
    expect(formatPercent(16, 200_000, "en")).toBe("<0.1%");
    expect(formatPercent(0, 200_000, "en")).toBe("0%");
  });
});
