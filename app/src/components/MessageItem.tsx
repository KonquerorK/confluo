import {
  AlertTriangle,
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Pencil,
  RefreshCw,
  Wrench,
} from "lucide-react";
import { memo, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ContentBlock, MessageNode } from "@/lib/contract";
import { cn, copyText, formatDuration, textOf } from "@/lib/utils";
import { Markdown } from "./Markdown";
import { Button } from "./ui/button";

function Collapsible({
  icon,
  label,
  open,
  onToggle,
  tone = "default",
  children,
}: {
  icon: ReactNode;
  label: ReactNode;
  open: boolean;
  onToggle: () => void;
  tone?: "default" | "danger";
  children: ReactNode;
}) {
  return (
    <div className={cn("rounded-[var(--radius)] border", tone === "danger" ? "border-danger/40" : "border-border")}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[0.82rem] text-muted hover:text-fg [&_svg]:size-3.5"
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <ChevronDown className={cn("transition-transform", open ? "rotate-180" : "")} />
      </button>
      {open ? <div className="border-t border-border px-3 py-2">{children}</div> : null}
    </div>
  );
}

function ThinkingBlock({ text, streaming, durationMs }: { text: string; streaming: boolean; durationMs?: number }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(streaming);
  // Ouvert pendant la réflexion, refermé automatiquement à la fin.
  useEffect(() => setOpen(streaming), [streaming]);
  const label = streaming
    ? t("message.thinking")
    : durationMs !== undefined
      ? t("message.thoughtFor", { duration: formatDuration(durationMs, i18n.language) })
      : t("message.thought");
  return (
    <Collapsible icon={<Brain className={streaming ? "animate-pulse text-accent" : ""} />} label={label} open={open} onToggle={() => setOpen((o) => !o)}>
      <div className="text-[0.88rem] whitespace-pre-wrap text-muted">{text}</div>
    </Collapsible>
  );
}

function prettyJson(input: unknown): string {
  if (typeof input === "string") {
    try {
      return JSON.stringify(JSON.parse(input), null, 2);
    } catch {
      return input;
    }
  }
  return JSON.stringify(input, null, 2);
}

function ToolCard({ block }: { block: Extract<ContentBlock, { type: "tool_use" | "tool_result" }> }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (block.type === "tool_use") {
    return (
      <Collapsible
        icon={<Wrench />}
        label={
          <>
            {t("message.toolCall")} <span className="font-mono text-fg">{block.name || "…"}</span>
          </>
        }
        open={open}
        onToggle={() => setOpen((o) => !o)}
      >
        <pre className="overflow-x-auto font-mono text-[0.8rem] text-muted">{prettyJson(block.input)}</pre>
      </Collapsible>
    );
  }
  return (
    <Collapsible
      icon={block.is_error ? <AlertTriangle /> : <Check />}
      label={block.is_error ? t("message.toolError") : t("message.toolResult")}
      open={open}
      onToggle={() => setOpen((o) => !o)}
      tone={block.is_error ? "danger" : "default"}
    >
      <pre className="overflow-x-auto font-mono text-[0.8rem] whitespace-pre-wrap text-muted">{block.content}</pre>
    </Collapsible>
  );
}

export interface MessageItemProps {
  node: MessageNode;
  streaming: boolean;
  sibling: { index: number; count: number };
  thinkingMs?: number;
  /** Libellé du modèle ayant produit la réponse. */
  modelLabel?: string;
  /** Le modèle diffère de la réponse assistant précédente. */
  modelChanged?: boolean;
  busy: boolean;
  onPrev: () => void;
  onNext: () => void;
  onRegenerate?: () => void;
  onEdit?: (text: string) => void;
}

export const MessageItem = memo(function MessageItem({
  node,
  streaming,
  sibling,
  thinkingMs,
  modelLabel,
  modelChanged,
  busy,
  onPrev,
  onNext,
  onRegenerate,
  onEdit,
}: MessageItemProps) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const isUser = node.role === "user";
  const text = textOf(node.content);
  const hasText = node.content.some((b) => b.type === "text" && b.text.length > 0);
  const lastBlock = node.content[node.content.length - 1];

  const copy = () =>
    void copyText(text).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });

  const nav =
    sibling.count > 1 ? (
      <div className="flex items-center text-[0.78rem] text-faint">
        <Button size="icon-sm" variant="ghost" disabled={sibling.index === 0 || busy} onClick={onPrev} aria-label={t("message.prev")}>
          <ChevronLeft />
        </Button>
        <span className="tabular-nums">
          {sibling.index + 1}/{sibling.count}
        </span>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={sibling.index >= sibling.count - 1 || busy}
          onClick={onNext}
          aria-label={t("message.next")}
        >
          <ChevronRight />
        </Button>
      </div>
    ) : null;

  if (isUser) {
    return (
      <div className="cf-enter group flex flex-col items-end gap-1" data-role="user">
        {editing ? (
          <div className="w-full max-w-[85%] rounded-[var(--radius)] border border-accent bg-surface-2 p-2">
            <textarea
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={Math.min(12, Math.max(2, draft.split("\n").length))}
              className="w-full resize-none bg-transparent text-[0.95rem] outline-none"
              aria-label={t("message.edit")}
            />
            <div className="mt-1 flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                {t("common.cancel")}
              </Button>
              <Button
                size="sm"
                variant="accent"
                disabled={!draft.trim() || busy}
                onClick={() => {
                  setEditing(false);
                  onEdit?.(draft.trim());
                }}
              >
                {t("message.resend")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="max-w-[85%] rounded-[var(--radius)] border border-border bg-surface-2 px-3 py-2 text-[0.95rem] whitespace-pre-wrap">
            {text}
          </div>
        )}
        <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          {nav}
          <Button size="icon-sm" variant="ghost" onClick={copy} aria-label={t("common.copy")}>
            {copied ? <Check /> : <Copy />}
          </Button>
          {onEdit ? (
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setDraft(text);
                setEditing(true);
              }}
              aria-label={t("message.edit")}
            >
              <Pencil />
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="cf-enter group flex flex-col gap-2" data-role="assistant">
      {modelChanged && modelLabel ? (
        <div className="flex items-center gap-2 text-[0.75rem] text-faint">
          <span className="h-px flex-1 bg-border" />
          {t("message.modelChanged", { model: modelLabel })}
          <span className="h-px flex-1 bg-border" />
        </div>
      ) : null}
      {node.content.map((b, i) => {
        const isLast = b === lastBlock;
        switch (b.type) {
          case "thinking":
            return (
              <ThinkingBlock
                key={i}
                text={b.text}
                streaming={streaming && isLast}
                durationMs={thinkingMs}
              />
            );
          case "text":
            return (
              <div key={i} className={cn(streaming && isLast ? "stream-caret" : "")}>
                <Markdown text={b.text} />
              </div>
            );
          case "tool_use":
          case "tool_result":
            return <ToolCard key={i} block={b} />;
          case "image":
            return (
              <div key={i} className="text-[0.82rem] text-muted">
                [image]
              </div>
            );
          default:
            return null;
        }
      })}
      {streaming && node.content.length === 0 ? (
        <div className="flex items-center gap-2 text-[0.85rem] text-muted">
          <span className="size-1.5 animate-pulse rounded-full bg-accent" />
          {t("message.waiting")}
        </div>
      ) : null}
      {node.status === "error" ? (
        <div className="flex items-start gap-2 rounded-[var(--radius)] border border-danger/40 bg-danger/10 px-3 py-2 text-[0.88rem]">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" />
          <div>
            <div className="text-fg">{node.error?.message ?? t("message.error")}</div>
            {node.error?.code ? <div className="mt-0.5 font-mono text-[0.75rem] text-faint">{node.error.code}</div> : null}
          </div>
        </div>
      ) : null}
      {node.status === "cancelled" ? (
        <div className="text-[0.8rem] text-faint italic">{t("message.cancelled")}</div>
      ) : null}
      {streaming ? null : (
        <div className="flex items-center gap-0.5 text-faint opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          {nav}
          {hasText ? (
            <Button size="icon-sm" variant="ghost" onClick={copy} aria-label={t("common.copy")}>
              {copied ? <Check /> : <Copy />}
            </Button>
          ) : null}
          {onRegenerate ? (
            <Button size="icon-sm" variant="ghost" disabled={busy} onClick={onRegenerate} aria-label={t("message.regenerate")}>
              <RefreshCw />
            </Button>
          ) : null}
          {modelLabel ? <span className="ml-1.5 font-mono text-[0.72rem]">{modelLabel}</span> : null}
          {node.usage ? (
            <span className="ml-1.5 font-mono text-[0.72rem]" title={t("message.tokens")}>
              {node.usage.input_tokens}→{node.usage.output_tokens}
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
});
