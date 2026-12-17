import { useEffect, useRef, useState } from "react";

export function motionEnabled(): boolean {
  if (typeof document === "undefined" || import.meta.env.MODE === "test") return false;
  if (document.documentElement.dataset.motion === "off") return false;
  return !(typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

/**
 * Écriture progressive : révèle `target` caractère par caractère à une vitesse
 * adaptée à l'arriéré (rattrape vite les gros chunks, reste fluide sinon).
 * Continue brièvement après la fin du flux pour finir l'animation.
 */
export function useSmoothText(target: string, active: boolean): string {
  const [shown, setShown] = useState(() => (active && motionEnabled() ? "" : target));
  const len = useRef(active && motionEnabled() ? 0 : target.length);
  useEffect(() => {
    if (!motionEnabled() || typeof requestAnimationFrame !== "function") {
      len.current = target.length;
      setShown(target);
      return;
    }
    if (len.current > target.length) len.current = target.length;
    if (len.current >= target.length) {
      setShown(target);
      return;
    }
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      if (now - last >= 24) {
        last = now;
        const backlog = target.length - len.current;
        let next = Math.min(target.length, len.current + Math.max(2, Math.ceil(backlog / (active ? 10 : 3))));
        const code = target.charCodeAt(next - 1);
        if (code >= 0xd800 && code <= 0xdbff) next += 1; // ne pas couper une paire UTF-16
        len.current = next;
        setShown(target.slice(0, next));
      }
      if (len.current < target.length) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, active]);
  return shown;
}

/** Valeur numérique interpolée vers `target` (ease-out, rAF) ; instantanée si animations coupées. */
export function useAnimatedNumber(target: number, durationMs = 550): number {
  const [value, setValue] = useState(target);
  const from = useRef(target);
  const current = useRef(target);
  useEffect(() => {
    if (!motionEnabled() || typeof requestAnimationFrame !== "function") {
      current.current = target;
      setValue(target);
      return;
    }
    from.current = current.current;
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / durationMs);
      const eased = 1 - (1 - p) ** 3;
      current.current = from.current + (target - from.current) * eased;
      setValue(current.current);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs]);
  return value;
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Raccourci clavier global (Ctrl/Cmd + touche). */
export function useHotkey(key: string, handler: (e: KeyboardEvent) => void, ctrl = true): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (ctrl && !(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() !== key.toLowerCase()) return;
      handler(e);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [key, handler, ctrl]);
}
