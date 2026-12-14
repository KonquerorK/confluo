import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

type Variant = "default" | "accent" | "ghost" | "outline" | "danger";
type Size = "sm" | "md" | "icon" | "icon-sm";

const variants: Record<Variant, string> = {
  default: "bg-surface-2 text-fg border border-border hover:bg-hover",
  accent: "bg-accent text-accent-fg hover:brightness-110 border border-transparent",
  ghost: "text-muted hover:text-fg hover:bg-hover border border-transparent",
  outline: "border border-border-strong text-fg hover:bg-hover",
  danger: "bg-danger text-white hover:brightness-110 border border-transparent",
};

const sizes: Record<Size, string> = {
  sm: "h-7 px-2.5 text-[0.85rem] gap-1.5",
  md: "h-8 px-3 text-[0.9rem] gap-2",
  icon: "h-8 w-8 justify-center",
  "icon-sm": "h-6 w-6 justify-center",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = "default", size = "md", type = "button", ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        "cf-press inline-flex shrink-0 items-center rounded-[var(--radius)] font-medium whitespace-nowrap transition-colors select-none",
        "disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-4 [&_svg]:shrink-0",
        variants[variant],
        sizes[size],
        className,
      )}
      {...props}
    />
  );
});
