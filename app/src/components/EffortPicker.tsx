/**
 * Effort de réflexion (modèles à raisonnement) : Auto (défaut du modèle),
 * Faible, Moyen, Élevé, Max. Traduit côté backend selon le provider.
 */
import { Check, ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ReasoningEffort } from "@/lib/contract";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "./ui/overlay";

export const EFFORTS: (ReasoningEffort | null)[] = [null, "low", "medium", "high", "max"];

function level(e: ReasoningEffort | null): number {
  return e === null ? 0 : EFFORTS.indexOf(e);
}

/** Quatre barres croissantes, remplies selon le niveau. */
function Bars({ value }: { value: ReasoningEffort | null }) {
  const n = level(value);
  return (
    <span className="flex h-3.5 items-end gap-[2px]" aria-hidden>
      {[1, 2, 3, 4].map((i) => (
        <span
          key={i}
          className={cn(
            "w-[3px] rounded-[1px] transition-colors duration-200",
            i <= n ? "bg-accent" : value === null ? "bg-border-strong" : "bg-border",
          )}
          style={{ height: `${30 + i * 17.5}%` }}
        />
      ))}
    </span>
  );
}

export function EffortPicker({
  value,
  onChange,
}: {
  value: ReasoningEffort | null;
  onChange: (v: ReasoningEffort | null) => void;
}) {
  const { t } = useTranslation();
  const key = (e: ReasoningEffort | null) => e ?? "auto";
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          className="gap-1.5 text-muted"
          aria-label={`${t("effort.label")} : ${t(`effort.${key(value)}`)}`}
          title={t("effort.label")}
        >
          <Bars value={value} />
          <span className="text-[0.8rem]">{t(`effort.${key(value)}`)}</span>
          <ChevronDown className="size-3 opacity-60" />
        </Button>
      </MenuTrigger>
      <MenuContent side="top" align="start" className="w-64">
        <div className="px-2 pt-1 pb-1.5 text-[0.72rem] font-semibold tracking-wider text-faint uppercase">
          {t("effort.label")}
        </div>
        {EFFORTS.map((e) => (
          <MenuItem key={key(e)} onSelect={() => onChange(e)} className="items-start">
            <span className="mt-0.5">
              <Bars value={e} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-fg">{t(`effort.${key(e)}`)}</span>
              <span className="block text-[0.75rem] text-faint">{t(`effort.${key(e)}Hint`)}</span>
            </span>
            {e === value ? <Check className="mt-0.5 text-accent-text" /> : null}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
