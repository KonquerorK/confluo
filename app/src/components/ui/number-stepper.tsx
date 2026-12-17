/**
 * Réglage numérique sans curseur : boutons − / +, saisie directe au clavier
 * (Entrée pour valider, Échap pour annuler) et préréglages optionnels.
 * Les valeurs sont exprimées en unités concrètes (px, ×…).
 */
import { Minus, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./button";

export interface StepperPreset {
  label: string;
  value: number;
}

export interface NumberStepperProps {
  id?: string;
  /** Libellé accessible (aussi utilisé par les tests et lecteurs d'écran). */
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  /** Nombre de décimales affichées (défaut : entier). */
  decimals?: number;
  presets?: StepperPreset[];
  onChange: (value: number) => void;
  disabled?: boolean;
  className?: string;
}

function roundTo(n: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

export function NumberStepper({
  id,
  label,
  value,
  min,
  max,
  step,
  unit,
  decimals = 0,
  presets,
  onChange,
  disabled,
  className,
}: NumberStepperProps) {
  const fmt = (n: number) => roundTo(n, decimals).toFixed(decimals);
  const [text, setText] = useState(() => fmt(value));

  useEffect(() => {
    setText(fmt(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, decimals]);

  const clamp = (n: number) => roundTo(Math.min(max, Math.max(min, n)), decimals);
  const commit = () => {
    const parsed = Number(text.trim().replace(",", "."));
    if (Number.isFinite(parsed)) {
      const next = clamp(parsed);
      setText(fmt(next));
      if (next !== value) onChange(next);
    } else {
      setText(fmt(value));
    }
  };
  const bump = (dir: 1 | -1) => {
    const next = clamp(value + dir * step);
    if (next !== value) onChange(next);
  };

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex items-center gap-1">
        <Button
          size="icon"
          variant="outline"
          aria-label={`${label} : diminuer`}
          disabled={disabled || value <= min}
          onClick={() => bump(-1)}
        >
          <Minus />
        </Button>
        <div className="flex h-8 items-center rounded-[var(--radius)] border border-border bg-bg px-2 focus-within:border-accent">
          <input
            id={id}
            type="text"
            inputMode="decimal"
            role="spinbutton"
            aria-label={label}
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={value}
            value={text}
            disabled={disabled}
            onChange={(e) => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commit();
              } else if (e.key === "Escape") {
                setText(fmt(value));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                bump(1);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                bump(-1);
              }
            }}
            className="w-12 bg-transparent text-center text-[0.86rem] tabular-nums outline-none disabled:opacity-50"
            spellCheck={false}
          />
          {unit ? <span className="pl-1 text-[0.76rem] text-faint">{unit}</span> : null}
        </div>
        <Button
          size="icon"
          variant="outline"
          aria-label={`${label} : augmenter`}
          disabled={disabled || value >= max}
          onClick={() => bump(1)}
        >
          <Plus />
        </Button>
      </div>
      {presets && presets.length > 0 ? (
        <div className="flex flex-wrap gap-1" role="group" aria-label={`${label} : préréglages`}>
          {presets.map((p) => (
            <button
              key={p.label}
              type="button"
              aria-pressed={value === p.value}
              disabled={disabled}
              onClick={() => onChange(clamp(p.value))}
              className={cn(
                "cf-press rounded-full border px-2 py-0.5 text-[0.72rem] tabular-nums transition-colors",
                value === p.value
                  ? "border-accent/50 bg-accent-soft text-accent-text"
                  : "border-border text-muted hover:text-fg",
              )}
            >
              {p.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
