import { useEffect, useState } from "react";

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
