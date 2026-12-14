import { forwardRef, type InputHTMLAttributes, type LabelHTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...props }, ref) {
    return (
      <input
        ref={ref}
        className={cn(
          "h-8 w-full rounded-[var(--radius)] border border-border bg-bg px-2.5 text-[0.9rem] text-fg",
          "placeholder:text-faint focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-soft)] focus:outline-none disabled:opacity-50",
          "transition-[border-color,box-shadow] duration-200",
          className,
        )}
        {...props}
      />
    );
  },
);

export function Label({ className, ...props }: LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn("text-[0.82rem] font-medium text-muted", className)} {...props} />;
}

/** Ligne de formulaire : libellé + aide à gauche, contrôle à droite. */
export function Field({
  label,
  hint,
  htmlFor,
  children,
  stacked = false,
}: {
  label: ReactNode;
  hint?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  stacked?: boolean;
}) {
  return (
    <div
      className={cn(
        "border-b border-border py-3 last:border-b-0",
        stacked ? "flex flex-col gap-2" : "flex items-center justify-between gap-6",
      )}
    >
      <div className="min-w-0">
        <Label htmlFor={htmlFor} className="text-fg">
          {label}
        </Label>
        {hint ? <p className="mt-0.5 text-[0.8rem] text-faint">{hint}</p> : null}
      </div>
      <div className={cn(stacked ? "w-full" : "shrink-0")}>{children}</div>
    </div>
  );
}

export function Select({
  className,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        "h-8 rounded-[var(--radius)] border border-border bg-bg px-2 text-[0.9rem] text-fg focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-soft)] focus:outline-none",
        "transition-[border-color,box-shadow] duration-200",
        className,
      )}
      {...props}
    />
  );
}
