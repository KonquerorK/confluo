import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import "@/i18n";
import { Markdown } from "./Markdown";

describe("rendu Markdown", () => {
  it("affiche les blocs de code avec langage, coloration et bouton copier", () => {
    const { container, getByText, getByRole } = render(
      <Markdown text={"```ts\nconst x: number = 1;\n```"} />,
    );
    expect(getByText("ts")).toBeInTheDocument();
    expect(container.querySelector("pre code.hljs")).not.toBeNull();
    expect(container.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(getByRole("button", { name: "Copier" })).toBeInTheDocument();
  });

  it("propose un téléchargement nommé avec la bonne extension", () => {
    const { getByRole } = render(<Markdown text={"```python\nprint('bonjour')\n```"} />);
    const btn = getByRole("button", { name: "Télécharger script.py" });
    expect(btn).toHaveTextContent("Télécharger");
    expect(btn.textContent).not.toContain("code.download");
  });

  it("respecte un nom de fichier explicite dans le bloc", () => {
    const { getByRole } = render(<Markdown text={'```ts title="src/app.ts"\nconst a = 1;\n```'} />);
    expect(getByRole("button", { name: "Télécharger app.ts" })).toBeInTheDocument();
  });

  it("rend les mathématiques avec KaTeX", () => {
    const { container } = render(<Markdown text={"Inline $a^2$ et bloc :\n\n$$\\int_0^1 x\\,dx$$"} />);
    expect(container.querySelectorAll(".katex").length).toBeGreaterThanOrEqual(2);
    expect(container.querySelector(".katex-display")).not.toBeNull();
  });

  it("rend les tableaux GFM", () => {
    const { container } = render(<Markdown text={"| a | b |\n|---|---|\n| 1 | 2 |"} />);
    expect(container.querySelector("table td")?.textContent).toBe("1");
  });

  it("neutralise le HTML brut et les liens dangereux", () => {
    const { container } = render(
      <Markdown
        text={'<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n<b>gras</b>\n\n[clic](javascript:alert(1))'}
      />,
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
    const a = container.querySelector("a");
    expect(a?.getAttribute("href") ?? "").not.toMatch(/javascript:/i);
  });

  it("ouvre les liens externes sans référent", () => {
    const { container } = render(<Markdown text={"[site](https://example.org)"} />);
    const a = container.querySelector("a");
    expect(a?.getAttribute("target")).toBe("_blank");
    expect(a?.getAttribute("rel")).toContain("noopener");
  });

  it("ne charge pas les images distantes", () => {
    const { container } = render(<Markdown text={"![logo](https://example.org/x.png)"} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("logo");
  });
});
