import { describe, expect, it } from "vitest";
import { normalizeMath } from "./markdown";

describe("normalizeMath", () => {
  it("transforme $$…$$ sur une ligne en bloc", () => {
    expect(normalizeMath("$$x^2$$")).toBe("$$\nx^2\n$$");
  });

  it("convertit \\[ \\] et \\( \\)", () => {
    expect(normalizeMath("\\[ a+b \\]")).toBe("$$\na+b\n$$");
    expect(normalizeMath("\\[\nE=mc^2\n\\]")).toBe("$$\nE=mc^2\n$$");
    expect(normalizeMath("soit \\( x \\) réel")).toBe("soit $x$ réel");
  });

  it("ne touche pas au code", () => {
    const fenced = "```\n$$x$$ \\(y\\)\n```";
    expect(normalizeMath(fenced)).toBe(fenced);
    expect(normalizeMath("voir `\\(a\\)` et \\(b\\)")).toBe("voir `\\(a\\)` et $b$");
  });

  it("laisse le texte ordinaire intact", () => {
    const s = "Prix : 5 $ et 10 $.\n\n- liste";
    expect(normalizeMath(s)).toBe(s);
  });
});
