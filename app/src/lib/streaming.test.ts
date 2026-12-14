import { describe, expect, it } from "vitest";
import type { ContentBlock } from "./contract";
import { applyOps, DeltaBuffer, type ContentOp } from "./streaming";

describe("tampon de streaming", () => {
  it("regroupe les deltas et ne flush qu'une fois par frame", () => {
    const frames: (() => void)[] = [];
    const flushed: Map<string, ContentOp[]>[] = [];
    const buf = new DeltaBuffer((b) => flushed.push(b), (cb) => frames.push(cb));

    buf.push("m1", { type: "thinking_delta", text: "je " });
    buf.push("m1", { type: "thinking_delta", text: "réfléchis" });
    buf.push("m1", { type: "text_delta", text: "Bon" });
    buf.push("m1", { type: "text_delta", text: "jour" });
    buf.push("m1", { type: "usage", usage: { input_tokens: 1, output_tokens: 2 } });
    buf.push("m2", { type: "text_delta", text: "autre" });

    expect(frames).toHaveLength(1);
    expect(flushed).toHaveLength(0);
    frames[0]!();
    expect(flushed).toHaveLength(1);
    expect(flushed[0]!.get("m1")).toEqual([
      { kind: "thinking", text: "je réfléchis" },
      { kind: "text", text: "Bonjour" },
    ]);
    expect(flushed[0]!.get("m2")).toEqual([{ kind: "text", text: "autre" }]);

    buf.push("m1", { type: "text_delta", text: " !" });
    expect(frames).toHaveLength(2);
  });

  it("flush explicite vide le tampon", () => {
    const flushed: Map<string, ContentOp[]>[] = [];
    const buf = new DeltaBuffer((b) => flushed.push(b), () => {});
    buf.push("m", { type: "text_delta", text: "x" });
    buf.flush();
    buf.flush();
    expect(flushed).toHaveLength(1);
    expect(buf.size).toBe(0);
  });

  it("applique les opérations en préservant l'ordre des blocs", () => {
    const start: ContentBlock[] = [{ type: "thinking", text: "a" }];
    const out = applyOps(start, [
      { kind: "thinking", text: "b" },
      { kind: "text", text: "Salut" },
      { kind: "text", text: " toi" },
    ]);
    expect(out).toEqual([
      { type: "thinking", text: "ab" },
      { type: "text", text: "Salut toi" },
    ]);
    expect(start).toEqual([{ type: "thinking", text: "a" }]);
  });

  it("reconstruit les appels d'outils par index", () => {
    const out = applyOps(
      [],
      [
        { kind: "tool", index: 0, id: "call_1", name: "meteo", args: '{"vil' },
        { kind: "tool", index: 1, id: "call_2", name: "heure", args: "{}" },
      ],
    );
    const out2 = applyOps(out, [{ kind: "tool", index: 0, args: 'le":"Paris"}' }]);
    const tool = out2[0] as Extract<ContentBlock, { type: "tool_use" }>;
    expect(tool.name).toBe("meteo");
    expect(tool.id).toBe("call_1");
    expect(JSON.parse(String(tool.input))).toEqual({ ville: "Paris" });
    expect(out2).toHaveLength(2);
  });
});
