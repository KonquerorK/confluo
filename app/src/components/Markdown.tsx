/**
 * Rendu Markdown sûr : GFM, maths (KaTeX), coloration, Mermaid à la demande.
 * Pas de HTML brut (aucun rehype-raw) : les balises sont ignorées.
 */
import { Check, Copy, Download, PenLine } from "lucide-react";
import type { Mermaid as MermaidApi } from "mermaid";
import { createContext, memo, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { useTranslation } from "react-i18next";
import { isTauri } from "@/lib/api";
import { normalizeMath } from "@/lib/markdown";
import { codeFilename, hasOpenFence, mimeFor } from "@/lib/files";
import { cn, copyText, downloadText } from "@/lib/utils";

/** Flux en cours : un bloc de code non refermé se termine en fin de texte. */
const StreamCtx = createContext<{ openFence: boolean; length: number }>({ openFence: false, length: 0 });

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  data?: { meta?: string | null };
  position?: { end?: { offset?: number } };
}

/** Texte brut d'un nœud hast (pour copier le code non coloré). */
export function hastText(node: HastNode | undefined): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(hastText).join("");
}

function codeElement(pre: HastNode | undefined): HastNode | undefined {
  return pre?.children?.find((c) => c.type === "element" && c.tagName === "code");
}

function codeLanguage(pre: HastNode | undefined): string | null {
  const code = codeElement(pre);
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
      className="cf-press flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.75rem] text-muted hover:bg-hover hover:text-fg [&_svg]:size-3.5"
      aria-label={t("common.copy")}
    >
      {done ? <Check className="text-ok" /> : <Copy />}
      {done ? t("common.copied") : t("common.copy")}
    </button>
  );
}

function DownloadButton({ filename, text }: { filename: string; text: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<"idle" | "done" | "error">("idle");
  const save = () => {
    void downloadText(filename, text, mimeFor(filename))
      .then((path) => {
        if (!path) return;
        setState("done");
        setTimeout(() => setState("idle"), 1800);
      })
      .catch(() => {
        setState("error");
        setTimeout(() => setState("idle"), 2500);
      });
  };
  return (
    <button
      type="button"
      onClick={save}
      className={cn(
        "cf-press flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.75rem] hover:bg-hover hover:text-fg [&_svg]:size-3.5",
        state === "done" ? "text-ok" : state === "error" ? "text-danger" : "text-muted",
      )}
      aria-label={t("code.downloadAs", { name: filename })}
      title={t("code.downloadAs", { name: filename })}
    >
      {state === "done" ? <Check /> : <Download />}
      {state === "done" ? t("code.downloaded") : t("code.download")}
    </button>
  );
}

/** Langages de script : nom par défaut « script.<ext> » pour un bloc sans nom. */
const SCRIPT_LANGS = new Set(["python", "py", "bash", "sh", "shell", "zsh", "powershell", "ps1", "ruby", "rb", "php", "r", "perl", "lua"]);

function CodeBlock({
  lang,
  raw,
  meta,
  writing = false,
  children,
}: {
  lang: string | null;
  raw: string;
  meta?: string | null;
  writing?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const filename = codeFilename(lang, meta, raw, lang && SCRIPT_LANGS.has(lang.toLowerCase()) ? "script" : "code");
  const named = Boolean(meta) || /^(?:\/\/|#|--|;|\/\*|<!--)\s*(?:file|fichier|path)/i.test(raw);
  const lines = raw.length === 0 ? 0 : raw.split("\n").length;
  return (
    <div
      className={cn(
        "overflow-hidden rounded-[var(--radius)] border bg-[var(--code-bg)] transition-[border-color,box-shadow] duration-300",
        writing ? "border-accent/50 shadow-[0_0_0_3px_var(--accent-soft)]" : "border-border",
      )}
      data-writing={writing || undefined}
    >
      <div className={cn("relative flex items-center gap-2 border-b border-border px-2.5 py-1", writing && "cf-shimmer")}>
        <span className="min-w-0 flex-1 truncate font-mono text-[0.75rem] text-faint">
          {named ? (
            <>
              <span className="text-muted">{filename}</span>
              {lang ? <span> · {lang}</span> : null}
            </>
          ) : (
            (lang ?? "text")
          )}
        </span>
        {writing ? (
          <span className="flex items-center gap-1.5 text-[0.72rem] text-accent-text" role="status">
            <PenLine className="size-3.5 animate-pulse" />
            {t("code.writing", { count: lines })}
          </span>
        ) : null}
        <CopyButton text={raw} />
        <DownloadButton filename={filename} text={raw} />
      </div>
      <pre className={cn("overflow-x-auto px-3 py-2.5 font-mono text-[0.85em] leading-relaxed", writing && "stream-caret")}>
        {children}
      </pre>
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

function Pre({ node, children }: { node: HastNode | undefined; children: ReactNode }) {
  const stream = useContext(StreamCtx);
  const lang = codeLanguage(node);
  const raw = hastText(node).replace(/\n$/, "");
  // Bloc non refermé qui court jusqu'à la fin du texte : en cours d'écriture.
  const end = node?.position?.end?.offset ?? -1;
  const writing = stream.openFence && end >= stream.length - 1;
  if (lang === "mermaid" && !writing) return <Mermaid code={raw} />;
  return (
    <CodeBlock lang={lang} raw={raw} meta={codeElement(node)?.data?.meta} writing={writing}>
      {children}
    </CodeBlock>
  );
}

const components: Components = {
  pre({ node, children }) {
    return <Pre node={node as HastNode | undefined}>{children}</Pre>;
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

export const Markdown = memo(function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const normalized = normalizeMath(text);
  const openFence = streaming && hasOpenFence(normalized);
  const ctx = useMemo(() => ({ openFence, length: normalized.length }), [openFence, normalized.length]);
  return (
    <StreamCtx.Provider value={ctx}>
      <div className="prose-confluo">
        <ReactMarkdown
          remarkPlugins={remarkPlugins}
          rehypePlugins={rehypePlugins as unknown as never}
          components={components}
          skipHtml
        >
          {normalized}
        </ReactMarkdown>
      </div>
    </StreamCtx.Provider>
  );
});
