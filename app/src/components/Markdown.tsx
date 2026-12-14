/**
 * Rendu Markdown sûr : GFM, maths (KaTeX), coloration, Mermaid à la demande.
 * Pas de HTML brut (aucun rehype-raw) : les balises sont ignorées.
 */
import { Check, Copy } from "lucide-react";
import type { Mermaid as MermaidApi } from "mermaid";
import { memo, useEffect, useId, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { useTranslation } from "react-i18next";
import { isTauri } from "@/lib/api";
import { normalizeMath } from "@/lib/markdown";
import { copyText } from "@/lib/utils";

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** Texte brut d'un nœud hast (pour copier le code non coloré). */
export function hastText(node: HastNode | undefined): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(hastText).join("");
}

function codeLanguage(pre: HastNode | undefined): string | null {
  const code = pre?.children?.find((c) => c.type === "element" && c.tagName === "code");
  const cls = code?.properties?.className;
  const list = Array.isArray(cls) ? (cls as unknown[]).map(String) : [];
  const lang = list.find((c) => c.startsWith("language-"));
  return lang ? lang.slice("language-".length) : null;
}

function CopyButton({ text }: { text: string }) {
  const { t } = useTranslation();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void copyText(text).then((ok) => {
          if (!ok) return;
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        });
      }}
      className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.75rem] text-muted hover:bg-hover hover:text-fg [&_svg]:size-3.5"
      aria-label={t("common.copy")}
    >
      {done ? <Check /> : <Copy />}
      {done ? t("common.copied") : t("common.copy")}
    </button>
  );
}

function CodeBlock({ lang, raw, children }: { lang: string | null; raw: string; children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-[var(--radius)] border border-border bg-[var(--code-bg)]">
      <div className="flex items-center justify-between border-b border-border px-2.5 py-1">
        <span className="font-mono text-[0.75rem] text-faint">{lang ?? "text"}</span>
        <CopyButton text={raw} />
      </div>
      <pre className="overflow-x-auto px-3 py-2.5 font-mono text-[0.85em] leading-relaxed">{children}</pre>
    </div>
  );
}

let mermaidLoader: Promise<MermaidApi> | null = null;

function loadMermaid() {
  mermaidLoader ??= import("mermaid").then((m) => {
    const dark = document.documentElement.dataset.theme !== "light";
    m.default.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: dark ? "dark" : "default",
      fontFamily: "inherit",
    });
    return m.default;
  });
  return mermaidLoader;
}

function Mermaid({ code }: { code: string }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadMermaid()
      .then((m) => m.render(`mmd${id}`, code))
      .then(({ svg }) => {
        // SVG produit par mermaid en securityLevel "strict" (assaini par DOMPurify).
        if (!cancelled && ref.current) ref.current.innerHTML = svg;
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [code, id]);
  if (error) return <CodeBlock lang="mermaid" raw={code}>{code}</CodeBlock>;
  return <div ref={ref} className="flex justify-center overflow-x-auto py-2" aria-label="diagramme" />;
}

const components: Components = {
  pre({ node, children }) {
    const lang = codeLanguage(node as HastNode | undefined);
    const raw = hastText(node as HastNode | undefined).replace(/\n$/, "");
    if (lang === "mermaid") return <Mermaid code={raw} />;
    return (
      <CodeBlock lang={lang} raw={raw}>
        {children}
      </CodeBlock>
    );
  },
  a({ href, children }) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        onClick={(e) => {
          // Dans Tauri : ouverture dans le navigateur système (http(s) / mailto uniquement).
          if (!isTauri() || !href || !/^(https?:|mailto:)/i.test(href)) return;
          e.preventDefault();
          void import("@tauri-apps/plugin-opener").then((m) => m.openUrl(href));
        }}
      >
        {children}
      </a>
    );
  },
  img({ alt }) {
    // Pas de chargement d'images distantes depuis le contenu (vie privée / CSP).
    return <span className="text-muted">[image{alt ? ` : ${alt}` : ""}]</span>;
  },
};

const remarkPlugins = [remarkGfm, remarkMath];
const rehypePlugins = [rehypeKatex, [rehypeHighlight, { detect: false }]] as const;

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose-confluo">
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins as unknown as never}
        components={components}
        skipHtml
      >
        {normalizeMath(text)}
      </ReactMarkdown>
    </div>
  );
});
