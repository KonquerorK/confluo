import { ArrowUp, Square } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./ui/button";

export function Composer({
  onSend,
  onStop,
  streaming,
  disabled,
  sendOnEnter,
  modelSlot,
  autoFocus = true,
}: {
  onSend: (text: string) => void;
  onStop: () => void;
  streaming: boolean;
  disabled: boolean;
  sendOnEnter: boolean;
  modelSlot: ReactNode;
  autoFocus?: boolean;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  // Hauteur automatique, bornée à 40 % de la fenêtre.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`;
  }, [text]);

  const canSend = text.trim().length > 0 && !disabled && !streaming;

  const submit = () => {
    if (!canSend) return;
    onSend(text.trim());
    setText("");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    const wantsSend = sendOnEnter ? !e.shiftKey : e.ctrlKey || e.metaKey;
    if (wantsSend) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div className="rounded-[calc(var(--radius)+3px)] border border-border-strong bg-surface focus-within:border-accent/70">
      <textarea
        ref={ref}
        autoFocus={autoFocus}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        rows={1}
        placeholder={t("composer.placeholder")}
        aria-label={t("composer.placeholder")}
        className="block max-h-[40vh] w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-[0.95rem] leading-relaxed outline-none placeholder:text-faint"
      />
      <div className="flex items-center gap-2 px-2 pb-2">
        {modelSlot}
        <div className="flex-1" />
        <span className="hidden text-[0.72rem] text-faint sm:inline">
          {sendOnEnter ? t("composer.hintEnter") : t("composer.hintCtrlEnter")}
        </span>
        {streaming ? (
          <Button size="icon" variant="outline" onClick={onStop} aria-label={t("composer.stop")} title={t("composer.stop")}>
            <Square className="fill-current" />
          </Button>
        ) : (
          <Button size="icon" variant="accent" disabled={!canSend} onClick={submit} aria-label={t("composer.send")} title={t("composer.send")}>
            <ArrowUp />
          </Button>
        )}
      </div>
    </div>
  );
}
