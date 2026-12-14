/**
 * Panneau « Contexte » (à droite, façon Claude Desktop) : occupation de la
 * fenêtre de contexte du modèle, barre segmentée par catégorie, détail en
 * jetons et pourcentages, espace libre, éléments différés.
 */
import { X } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  CONTEXT_CATEGORIES,
  contextUsage,
  formatPercent,
  formatTokens,
  type ContextCategory,
  type ContextUsage,
} from "@/lib/context";
import type { MessageNode, ModelEntry } from "@/lib/contract";
import { useAnimatedNumber } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";

export const CATEGORY_COLOR: Record<ContextCategory, string> = {
  system: "var(--c-faint)",
  user: "var(--accent)",
  assistant: "var(--tone-2)",
  tools: "var(--tone-3)",
  attachments: "var(--c-warn)",
};

function AnimatedTokens({ value, locale }: { value: number; locale: string }) {
  const v = useAnimatedNumber(value);
  return <>{formatTokens(v, locale)}</>;
}

/** Petite jauge circulaire pour le bouton d'en-tête. */
export function ContextRing({ ratio, className }: { ratio: number; className?: string }) {
  const r = 6.5;
  const c = 2 * Math.PI * r;
  const shown = useAnimatedNumber(Math.min(1, Math.max(0, ratio)));
  const tone = ratio >= 0.9 ? "var(--c-danger)" : ratio >= 0.7 ? "var(--c-warn)" : "var(--accent)";
  return (
    <svg viewBox="0 0 16 16" className={cn("size-4 -rotate-90", className)} aria-hidden>
      <circle cx="8" cy="8" r={r} fill="none" stroke="var(--c-border-strong)" strokeWidth="2" />
      <circle
        cx="8"
        cy="8"
        r={r}
        fill="none"
        stroke={tone}
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - shown)}
      />
    </svg>
  );
}

export function useContextUsage(path: MessageNode[], model: ModelEntry | undefined) {
  return useMemo(() => contextUsage(path, model?.capabilities.maxContext), [path, model?.capabilities.maxContext]);
}

export function ContextPanel({
  open,
  onClose,
  usage,
  model,
}: {
  open: boolean;
  onClose: () => void;
  usage: ContextUsage;
  model: ModelEntry | undefined;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language || "fr";
  const free = Math.max(0, usage.max - usage.used);
  const pct = useAnimatedNumber(usage.max > 0 ? (usage.used / usage.max) * 100 : 0);
  const pctLabel = new Intl.NumberFormat(locale, { maximumFractionDigits: pct > 0 && pct < 1 ? 1 : 0 }).format(pct);

  return (
    <aside
      aria-label={t("context.title")}
      aria-hidden={!open}
      inert={!open}
      className={cn(
        "shrink-0 overflow-hidden border-border bg-surface",
        "transition-[width,opacity,border-color] duration-[var(--dur-slow)] ease-[var(--ease-out)]",
        open ? "w-80 border-l opacity-100" : "w-0 border-l-0 opacity-0",
      )}
    >
      <div className="flex h-full w-80 flex-col">
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-3">
          <h2 className="text-[0.9rem] font-semibold">{t("context.title")}</h2>
          <Button size="icon-sm" variant="ghost" onClick={onClose} aria-label={t("context.close")}>
            <X />
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <div className="truncate font-mono text-[0.75rem] text-faint" title={model?.id}>
            {model?.displayName ?? t("models.none")}
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-[1.35rem] font-semibold tabular-nums">
              {t("context.used", { percent: pctLabel })}
            </span>
            <span className="text-[0.82rem] text-muted tabular-nums">
              <AnimatedTokens value={usage.used} locale={locale} /> / {formatTokens(usage.max, locale)}
              {usage.maxKnown ? "" : " ≈"}
            </span>
          </div>

          {/* Barre segmentée : chaque catégorie occupe sa part de la fenêtre. */}
          <div
            className="mt-3 flex h-2.5 w-full gap-px overflow-hidden rounded-full bg-surface-2 ring-1 ring-border"
            role="img"
            aria-label={t("context.barLabel", { used: formatTokens(usage.used, locale), max: formatTokens(usage.max, locale) })}
          >
            {CONTEXT_CATEGORIES.map((c) => {
              const w = usage.max > 0 ? (usage.tokens[c] / usage.max) * 100 : 0;
              return (
                <div
                  key={c}
                  className="cf-grow h-full first:rounded-l-full"
                  style={{
                    width: open ? `${w}%` : "0%",
                    minWidth: usage.tokens[c] > 0 && open ? 3 : 0,
                    background: CATEGORY_COLOR[c],
                  }}
                />
              );
            })}
          </div>

          <ul className="mt-4 space-y-0.5 text-[0.84rem]">
            {CONTEXT_CATEGORIES.map((c, i) => (
              <li
                key={c}
                className={cn(
                  "flex items-center gap-2.5 rounded px-1.5 py-1 transition-colors hover:bg-hover",
                  open && "cf-enter",
                )}
                style={{ animationDelay: `${60 + i * 35}ms` }}
              >
                <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: CATEGORY_COLOR[c] }} />
                <span className="min-w-0 flex-1 truncate">{t(`context.cat.${c}`)}</span>
                <span className="text-muted tabular-nums">
                  <AnimatedTokens value={usage.tokens[c]} locale={locale} />
                </span>
                <span className="w-12 text-right text-faint tabular-nums">
                  {formatPercent(usage.tokens[c], usage.max, locale)}
                </span>
              </li>
            ))}
            <li
              className={cn("flex items-center gap-2.5 rounded px-1.5 py-1", open && "cf-enter")}
              style={{ animationDelay: `${60 + CONTEXT_CATEGORIES.length * 35}ms` }}
            >
              <span className="size-2.5 shrink-0 rounded-[3px] border border-border-strong" />
              <span className="min-w-0 flex-1 truncate">{t("context.free")}</span>
              <span className="text-muted tabular-nums">
                <AnimatedTokens value={free} locale={locale} />
              </span>
              <span className="w-12 text-right text-faint tabular-nums">{formatPercent(free, usage.max, locale)}</span>
            </li>
          </ul>

          <div className="mt-4 border-t border-border pt-3">
            <div className="text-[0.72rem] font-semibold tracking-wider text-faint uppercase">{t("context.deferred")}</div>
            <div className="mt-1.5 flex items-center gap-2.5 px-1.5 py-1 text-[0.84rem] text-muted">
              <span className="size-2.5 shrink-0 rounded-[3px] border border-dashed border-border-strong" />
              <span className="min-w-0 flex-1 truncate">{t("context.thinking")}</span>
              <span className="tabular-nums">{usage.deferredThinking > 0 ? formatTokens(usage.deferredThinking, locale) : "—"}</span>
              <span className="w-12 text-right text-faint">—</span>
            </div>
            <p className="mt-1 px-1.5 text-[0.76rem] text-faint">{t("context.deferredHint")}</p>
          </div>

          <p className="mt-4 text-[0.76rem] text-faint">
            {usage.measured ? t("context.measured") : t("context.estimated")}
            {usage.maxKnown ? "" : ` ${t("context.unknownMax", { max: formatTokens(usage.max, locale) })}`}
          </p>
        </div>
      </div>
    </aside>
  );
}
