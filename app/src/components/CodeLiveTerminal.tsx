/**
 * Terminal interactif du mode Code (xterm.js) relié au shell du dossier de
 * travail par les commandes terminal_* et les événements terminal:data/exit.
 * Les couleurs viennent des jetons CSS du thème courant (aucune couleur en dur).
 */
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { SquareTerminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, on, toAppError } from "@/lib/api";

function cssVar(name: string): string | undefined {
  if (typeof window === "undefined") return undefined;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || undefined;
}

function xtermTheme(): ITheme {
  const fg = cssVar("--c-fg");
  const bg = cssVar("--c-bg");
  const cursor = cssVar("--accent");
  const ok = cssVar("--c-ok");
  const danger = cssVar("--c-danger");
  const warn = cssVar("--c-warn");
  const muted = cssVar("--c-muted");
  return {
    ...(fg ? { foreground: fg } : {}),
    ...(bg ? { background: bg } : {}),
    ...(cursor ? { cursor } : {}),
    ...(ok ? { green: ok, brightGreen: ok } : {}),
    ...(danger ? { red: danger, brightRed: danger } : {}),
    ...(warn ? { yellow: warn, brightYellow: warn } : {}),
    ...(muted ? { brightBlack: muted } : {}),
  };
}

export function CodeLiveTerminal({
  workspace,
  conversationId,
}: {
  workspace: string;
  conversationId: string | null;
}) {
  const { t } = useTranslation();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ws = workspace.trim();
  const termId = conversationId ?? `ws:${ws}`;

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !ws) return;
    let disposed = false;
    let term: Terminal | null = null;
    let fit: FitAddon | null = null;
    let observer: ResizeObserver | null = null;
    let offData: (() => void) | null = null;
    let offExit: (() => void) | null = null;
    let unsubData: { dispose: () => void } | null = null;
    let unsubResize: { dispose: () => void } | null = null;
    setError(null);

    const start = async () => {
      try {
        term = new Terminal({
          cursorBlink: true,
          fontSize: 12,
          fontFamily: cssVar("--font-mono-stack") ?? "monospace",
          theme: xtermTheme(),
          scrollback: 1000,
          convertEol: false,
        });
        fit = new FitAddon();
        term.loadAddon(fit);
        term.open(host);
        try {
          fit.fit();
        } catch {
          /* conteneur pas encore mesuré */
        }
        const cols = term.cols || 80;
        const rows = term.rows || 24;
        unsubData = term.onData((data) => {
          void api.terminalWrite(termId, data).catch(() => {});
        });
        unsubResize = term.onResize(({ cols: c, rows: r }) => {
          void api.terminalResize(termId, c, r).catch(() => {});
        });
        offData = await on("terminal:data", (e) => {
          if (e.id === termId) term?.write(e.data);
        });
        offExit = await on("terminal:exit", (e) => {
          if (e.id === termId) {
            term?.write(`\r\n[${t("code.terminal.exited", { code: e.code ?? "?" })}]\r\n`);
          }
        });
        if (disposed) {
          offData();
          offExit();
          return;
        }
        await api.terminalOpen(termId, ws, cols, rows);
        if (disposed) return;
        observer = new ResizeObserver(() => {
          try {
            fit?.fit();
          } catch {
            /* conteneur masqué */
          }
        });
        observer.observe(host);
        window.requestAnimationFrame(() => {
          try {
            fit?.fit();
          } catch {
            /* conteneur masqué */
          }
        });
      } catch (e) {
        if (!disposed) setError(toAppError(e).message);
      }
    };
    void start();

    return () => {
      disposed = true;
      observer?.disconnect();
      offData?.();
      offExit?.();
      unsubData?.dispose();
      unsubResize?.dispose();
      void api.terminalClose(termId).catch(() => {});
      term?.dispose();
    };
  }, [termId, ws, t]);

  if (!ws) {
    return <p className="text-[0.76rem] text-faint">{t("code.files.noWorkspace")}</p>;
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-code-terminal-live>
      <div className="flex min-w-0 items-center gap-1.5">
        <SquareTerminal className="size-3.5 shrink-0 text-accent-text" />
        <span className="shrink-0 text-[0.72rem] font-medium text-fg">
          {t("code.terminal.liveLabel")}
        </span>
        <span className="min-w-0 flex-1 truncate text-right text-[0.66rem] text-faint" title={t("code.terminal.liveHint")}>
          {t("code.terminal.liveHint")}
        </span>
      </div>
      {error ? (
        <p role="alert" className="rounded border border-danger/40 bg-danger/10 px-2 py-1.5 text-[0.74rem] text-danger">
          {error}
        </p>
      ) : null}
      <div
        ref={hostRef}
        aria-label={t("code.terminal.liveLabel")}
        className="cf-enter h-56 w-full min-w-0 overflow-hidden rounded-[var(--radius)] border border-border bg-bg p-1.5"
      />
    </div>
  );
}
