/**
 * Panneau de contexte du mode Code : dossier de travail, branche Git,
 * instructions projet, fichiers inclus (ajout/retrait), modèle courant, outils
 * MCP actifs, niveau d'autorisation et occupation de la fenêtre en jetons.
 */
import { useQuery } from "@tanstack/react-query";
import {
  FileText,
  FolderOpen,
  GitBranch,
  Info,
  Plus,
  ShieldCheck,
  Wrench,
  X,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import type { ApprovalLevel } from "@/lib/contract";
import { formatTokens } from "@/lib/context";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const LEVELS: ApprovalLevel[] = ["manual", "acceptEdits", "plan", "auto", "bypass"];

export interface CodeContextPanelProps {
  workspace: string;
  files: string[];
  onAddFile: (path: string) => void;
  onRemoveFile: (path: string) => void;
  modelLabel: string;
  /** Jetons estimés de la conversation active. */
  conversationTokens: number;
  /** Taille de la fenêtre de contexte du modèle (ou valeur par défaut). */
  maxTokens: number;
  approvalLevel: ApprovalLevel;
  onApprovalLevel: (level: ApprovalLevel) => void;
  onClose: () => void;
  /** Rend uniquement le contenu, sans cadre latéral ni en-tête (panneau à onglets). */
  embedded?: boolean;
}

export function CodeContextPanel({
  workspace,
  files,
  onAddFile,
  onRemoveFile,
  modelLabel,
  conversationTokens,
  maxTokens,
  approvalLevel,
  onApprovalLevel,
  onClose,
  embedded = false,
}: CodeContextPanelProps) {
  const { t, i18n } = useTranslation();
  const [draft, setDraft] = useState("");

  const q = useQuery({
    queryKey: ["code-context", workspace, files],
    queryFn: () => api.codeContext(workspace, files),
    enabled: workspace.trim().length > 0,
  });
  const info = q.data;

  const instructionTokens = (info?.instructions ?? []).reduce((s, f) => s + f.tokens, 0);
  const includedTokens = (info?.files ?? []).reduce((s, f) => s + (f.exists ? f.tokens : 0), 0);
  const projectTokens = instructionTokens + includedTokens;
  const used = conversationTokens + projectTokens;
  const max = Math.max(1, maxTokens);
  const pct = Math.min(100, Math.round((used / max) * 100));
  const free = Math.max(0, max - used);

  const add = () => {
    const value = draft.trim();
    if (!value) return;
    onAddFile(value);
    setDraft("");
  };

  const fileRows = info?.files ?? files.map((p) => ({ path: p, sizeBytes: 0, tokens: 0, exists: true }));

  const body = (
    <>
      <section className="flex flex-col gap-1">
        <h3 className="flex items-center gap-1.5 text-[0.68rem] font-semibold tracking-wider text-faint uppercase">
          <FolderOpen className="size-3" /> {t("code.context.folder")}
        </h3>
        <p className="break-all font-mono text-[0.72rem] text-muted">
          {workspace.trim() || t("code.context.noFolder")}
        </p>
        {info && !info.exists ? (
          <p className="text-[0.72rem] text-danger">{t("code.context.folderMissing")}</p>
        ) : null}
        <p className="flex items-center gap-1.5 text-[0.74rem]">
          <GitBranch className="size-3.5 shrink-0 text-faint" />
          {info?.branch ? (
            <span className="rounded bg-accent-soft px-1.5 py-px font-mono text-[0.72rem] text-accent-text">
              {info.branch}
            </span>
          ) : (
            <span className="text-faint">{workspace.trim() ? t("code.context.noGit") : "—"}</span>
          )}
        </p>
        {info?.gitRoot && info.gitRoot !== info.workspace ? (
          <p className="truncate font-mono text-[0.68rem] text-faint" title={info.gitRoot}>
            {info.gitRoot}
          </p>
        ) : null}
      </section>

      <section className="flex flex-col gap-1">
        <h3 className="flex items-center gap-1.5 text-[0.68rem] font-semibold tracking-wider text-faint uppercase">
          <ShieldCheck className="size-3" /> {t("code.context.approval")}
        </h3>
        <div role="group" aria-label={t("code.context.approval")} className="flex flex-wrap gap-1">
          {LEVELS.map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={approvalLevel === l}
              onClick={() => {
                if (l === "bypass" && approvalLevel !== "bypass" && !window.confirm(t("code.context.bypassConfirm"))) {
                  return;
                }
                onApprovalLevel(l);
              }}
              className={cn(
                "cf-press rounded-[var(--radius)] border px-2 py-1 text-[0.72rem] transition-colors",
                approvalLevel === l
                  ? l === "bypass"
                    ? "border-danger/40 bg-danger/15 text-danger"
                    : l === "plan"
                      ? "border-accent/40 bg-accent-soft text-accent-text"
                      : "border-border-strong bg-surface-2 text-fg"
                  : "border-border text-muted hover:text-fg",
              )}
            >
              {t(`code.context.levels.${l}`)}
            </button>
          ))}
        </div>
        <p className="text-[0.72rem] leading-relaxed text-faint">
          {t(`code.context.levelHints.${approvalLevel}`)}
        </p>
      </section>

      <section className="flex flex-col gap-1">
        <h3 className="text-[0.68rem] font-semibold tracking-wider text-faint uppercase">
          {t("code.context.model")}
        </h3>
        <p className="truncate font-mono text-[0.74rem]" title={modelLabel}>
          {modelLabel || "—"}
        </p>
      </section>

      <section className="flex flex-col gap-1.5">
        <h3 className="text-[0.68rem] font-semibold tracking-wider text-faint uppercase">
          {t("code.context.window")}
        </h3>
        <div
          role="progressbar"
          aria-label={t("code.context.window")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          className="h-1.5 overflow-hidden rounded-full bg-border"
        >
          <div
            className={cn("cf-grow h-full rounded-full transition-[width]", pct > 85 ? "bg-warn" : "bg-accent")}
            style={{ width: `${pct}%` }}
          />
        </div>
        <p className="text-[0.74rem] tabular-nums">
          {formatTokens(used, i18n.language)} / {formatTokens(max, i18n.language)} · {pct} %
        </p>
        <ul className="flex flex-col gap-0.5 text-[0.72rem] text-faint tabular-nums">
          <li className="flex justify-between gap-2">
            <span>{t("code.context.conversation")}</span>
            <span>{formatTokens(conversationTokens, i18n.language)}</span>
          </li>
          <li className="flex justify-between gap-2">
            <span>{t("code.context.projectContext")}</span>
            <span>{formatTokens(projectTokens, i18n.language)}</span>
          </li>
          <li className="flex justify-between gap-2">
            <span>{t("code.context.free")}</span>
            <span>{formatTokens(free, i18n.language)}</span>
          </li>
        </ul>
        <p className="text-[0.68rem] text-faint">{t("code.context.estimateHint")}</p>
      </section>

      <section className="flex flex-col gap-1">
        <h3 className="flex items-center gap-1.5 text-[0.68rem] font-semibold tracking-wider text-faint uppercase">
          <FileText className="size-3" /> {t("code.context.instructions")}
        </h3>
        {q.isLoading && workspace.trim() ? (
          <p className="text-[0.72rem] text-faint">{t("common.loading")}</p>
        ) : info && info.instructions.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {info.instructions.map((f) => (
              <li key={f.path} className="flex items-center gap-1.5 rounded border border-border bg-bg/40 px-2 py-1">
                <span className="min-w-0 flex-1 truncate font-mono text-[0.72rem]" title={f.path}>
                  {f.path}
                </span>
                <span className="shrink-0 text-[0.68rem] text-faint tabular-nums">
                  {formatTokens(f.tokens, i18n.language)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[0.72rem] text-faint">{t("code.context.noInstructions")}</p>
        )}
      </section>

      <section className="flex flex-col gap-1">
        <h3 className="flex items-center gap-1.5 text-[0.68rem] font-semibold tracking-wider text-faint uppercase">
          <Plus className="size-3" /> {t("code.context.included")}
        </h3>
        <form
          className="flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <Input
            aria-label={t("code.context.filesPlaceholder")}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t("code.context.filesPlaceholder")}
            className="h-7 font-mono text-[0.72rem]"
            spellCheck={false}
          />
          <Button size="icon-sm" variant="outline" type="submit" aria-label={t("code.context.addFile")} disabled={!draft.trim()}>
            <Plus />
          </Button>
        </form>
        {fileRows.length === 0 ? (
          <p className="text-[0.72rem] text-faint">{t("code.context.noFiles")}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {fileRows.map((f) => (
              <li
                key={f.path}
                className={cn(
                  "flex items-center gap-1.5 rounded border px-2 py-1",
                  f.exists ? "border-border bg-bg/40" : "border-danger/40 bg-danger/10",
                )}
              >
                <span className="min-w-0 flex-1 truncate font-mono text-[0.72rem]" title={f.path}>
                  {f.path}
                </span>
                <span className={cn("shrink-0 text-[0.68rem] tabular-nums", f.exists ? "text-faint" : "text-danger")}>
                  {f.exists ? formatTokens(f.tokens, i18n.language) : t("code.context.fileMissing")}
                </span>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`${t("code.context.removeFile")} ${f.path}`}
                  title={t("code.context.removeFile")}
                  onClick={() => onRemoveFile(f.path)}
                >
                  <X />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-1">
        <h3 className="flex items-center gap-1.5 text-[0.68rem] font-semibold tracking-wider text-faint uppercase">
          <Wrench className="size-3" /> {t("code.context.mcpTools")}
        </h3>
        {info && info.mcpServers.some((s) => s.connected) ? (
          <ul className="flex flex-col gap-1.5">
            {info.mcpServers
              .filter((s) => s.connected)
              .map((s) => (
                <li key={s.name} className="rounded border border-border bg-bg/40 px-2 py-1">
                  <div className="flex items-center gap-1.5">
                    <span className="size-1.5 rounded-full bg-ok" />
                    <span className="font-mono text-[0.72rem]">{s.name}</span>
                    <span className="ml-auto text-[0.68rem] text-faint">
                      {t("code.context.toolsCount", { count: s.tools.length })}
                    </span>
                  </div>
                  {s.tools.length ? (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {s.tools.map((tool) => (
                        <span
                          key={tool}
                          className="rounded-full border border-border px-1.5 py-px font-mono text-[0.66rem] text-muted"
                        >
                          {tool}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </li>
              ))}
          </ul>
        ) : (
          <p className="text-[0.72rem] text-faint">{t("code.context.noMcp")}</p>
        )}
      </section>
    </>
  );

  if (embedded) {
    return <div className="flex flex-col gap-3 text-[0.78rem]">{body}</div>;
  }

  return (
    <aside
      aria-label={t("code.context.title")}
      className="cf-enter flex w-72 shrink-0 flex-col gap-3 overflow-y-auto border-l border-border bg-surface/60 px-3 py-3 text-[0.78rem]"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-[0.8rem] font-semibold tracking-wide">
          <Info className="size-3.5 text-accent-text" /> {t("code.context.title")}
        </h2>
        <Button size="icon-sm" variant="ghost" aria-label={t("code.context.close")} onClick={onClose}>
          <X />
        </Button>
      </div>
      {body}
    </aside>
  );
}
