import { ArrowUp, FileUp, FolderUp, Loader2, Mic, Paperclip, Square } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import {
  entriesFromDataTransfer,
  entriesFromFiles,
  readEntries,
  type Attachment,
  type ReadResult,
} from "@/lib/attachments";
import { api, toAppError } from "@/lib/api";
import type { ContentBlock } from "@/lib/contract";
import { useSettings } from "@/lib/queries";
import { blobToBase64, pickRecorderMime, recordingSupported } from "@/lib/voice";
import {
  getWhisperStatus,
  subscribeWhisper,
  transcribeLocal,
  whisperPhaseLabelKey,
} from "@/lib/whisper";
import { cn } from "@/lib/utils";
import { AttachmentChip } from "./FileCard";
import { Button } from "./ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "./ui/overlay";

function hasFiles(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}

export function Composer({
  onSend,
  onStop,
  streaming,
  disabled,
  sendOnEnter,
  modelSlot,
  toolsSlot,
  dropTarget,
  supportsImages = true,
  autoFocus = true,
}: {
  onSend: (text: string, attachments: ContentBlock[]) => void;
  onStop: () => void;
  streaming: boolean;
  disabled: boolean;
  sendOnEnter: boolean;
  modelSlot: ReactNode;
  /** Contrôles additionnels (effort, voix…) à côté du sélecteur de modèle. */
  toolsSlot?: ReactNode;
  /** Zone qui accepte le glisser-déposer (défaut : le composer seul). */
  dropTarget?: RefObject<HTMLElement | null>;
  supportsImages?: boolean;
  autoFocus?: boolean;
}) {
  const { t } = useTranslation();
  const { data: settings } = useSettings();
  const voiceRef = useRef(settings?.voice);
  voiceRef.current = settings?.voice;
  const uiLangRef = useRef(settings?.language);
  uiLangRef.current = settings?.language;
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const [reading, setReading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const dirInput = useRef<HTMLInputElement>(null);
  // Toujours la liste courante dans les gestionnaires natifs.
  const current = useRef(attachments);
  current.current = attachments;
  // Dictée : enregistrement micro puis transcription (API Whisper du provider).
  const [recording, setRecording] = useState(false);
  const [recSecs, setRecSecs] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timerRef.current) clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const startDictation = async () => {
    if (!recordingSupported()) return;
    setNotice(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = pickRecorderMime();
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      streamRef.current = stream;
      recorderRef.current = rec;
      chunksRef.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        recorderRef.current = null;
        if (timerRef.current) clearInterval(timerRef.current);
        if (mounted.current) {
          setRecording(false);
          setRecSecs(0);
        }
        const type = rec.mimeType || mime || "audio/webm";
        const blob = new Blob(chunksRef.current, { type });
        chunksRef.current = [];
        if (!blob.size || !mounted.current) return;
        setTranscribing(true);
        void (async () => {
          let unsubscribe: (() => void) | undefined;
          try {
            const voice = voiceRef.current;
            const source = voice?.transcribeSource === "provider" ? "provider" : "local";
            let text: string;
            if (source === "local") {
              // Dictée locale : le modèle se télécharge au premier usage (progression affichée).
              const showStatus = () => {
                const st = getWhisperStatus();
                if (!mounted.current) return;
                const pct = st.phase === "downloading" && st.progress !== null ? ` ${Math.round(st.progress * 100)} %` : "";
                setNotice(t("voice.localProgress", { status: `${t(whisperPhaseLabelKey(st))}${pct}` }));
              };
              unsubscribe = subscribeWhisper(showStatus);
              text = await transcribeLocal(blob, voice?.language ?? uiLangRef.current ?? undefined);
              if (mounted.current) setNotice(null);
            } else {
              text = await api.transcribeAudio(await blobToBase64(blob), type);
            }
            if (!mounted.current) return;
            if (text.trim()) {
              setText((prev) => {
                const sep = prev && !/\s$/.test(prev) ? " " : "";
                return `${prev}${sep}${text.trim()}`;
              });
              requestAnimationFrame(() => ref.current?.focus());
            }
          } catch (e) {
            if (mounted.current) {
              const message = e instanceof Error ? e.message : toAppError(e).message;
              setNotice(t("voice.dictateError", { message }));
            }
          } finally {
            unsubscribe?.();
            if (mounted.current) setTranscribing(false);
          }
        })();
      };
      rec.start();
      setRecording(true);
      setRecSecs(0);
      timerRef.current = setInterval(() => setRecSecs((s) => s + 1), 1000);
    } catch {
      setNotice(t("voice.micError"));
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  const stopDictation = () => {
    recorderRef.current?.stop();
  };

  // Hauteur automatique, bornée à 40 % de la fenêtre.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`;
  }, [text]);

  const report = useCallback(
    (r: ReadResult) => {
      if (!r.skipped.length) return setNotice(null);
      // Nomme chaque fichier ignoré et la raison, pour savoir lequel corriger.
      const shown = r.skipped
        .slice(0, 4)
        .map((s) => `${s.path.split(/[\\/]/).pop() || s.path} (${t(`attach.skip.${s.reason}`)})`);
      const extra = r.skipped.length > shown.length ? ` +${r.skipped.length - shown.length}` : "";
      setNotice(t("attach.skippedList", { list: shown.join(", ") + extra }));
    },
    [t],
  );

  const add = useCallback(
    async (load: () => Promise<Parameters<typeof readEntries>[0]>) => {
      setReading(true);
      try {
        const r = await readEntries(await load(), current.current);
        setAttachments((a) => [...a, ...r.attachments]);
        report(r);
        ref.current?.focus();
      } catch {
        setNotice(t("attach.readError"));
      } finally {
        setReading(false);
      }
    },
    [report, t],
  );

  // Glisser-déposer natif (fichiers et dossiers) sur la zone cible.
  useEffect(() => {
    const el = dropTarget?.current ?? box.current;
    if (!el) return;
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth += 1;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e) || !e.dataTransfer) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const dt = e.dataTransfer;
      // Les entrées doivent être capturées pendant l'événement.
      const pending = entriesFromDataTransfer(dt);
      void add(() => pending);
    };
    el.addEventListener("dragenter", enter);
    el.addEventListener("dragover", over);
    el.addEventListener("dragleave", leave);
    el.addEventListener("drop", drop);
    return () => {
      el.removeEventListener("dragenter", enter);
      el.removeEventListener("dragover", over);
      el.removeEventListener("dragleave", leave);
      el.removeEventListener("drop", drop);
    };
  }, [dropTarget, add]);

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files);
    if (!files.length) return;
    e.preventDefault();
    void add(async () => entriesFromFiles(files.map((f, i) => (f.name ? f : new File([f], `image-${i + 1}.png`, { type: f.type })))));
  };

  const hasImages = attachments.some((a) => a.kind === "image");
  const canSend = (text.trim().length > 0 || attachments.length > 0) && !disabled && !streaming && !reading;

  const submit = () => {
    if (!canSend) return;
    onSend(
      text.trim(),
      attachments.map((a) => a.block),
    );
    setText("");
    setAttachments([]);
    setNotice(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    const wantsSend = sendOnEnter ? !e.shiftKey : e.ctrlKey || e.metaKey;
    if (wantsSend) {
      e.preventDefault();
      submit();
    }
  };

  const pick = (input: HTMLInputElement | null) => {
    if (!input) return;
    input.value = "";
    input.click();
  };

  return (
    <>
      {dragging ? (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-bg/70 backdrop-blur-[2px]">
          <div className="flex flex-col items-center gap-2 rounded-[calc(var(--radius)+6px)] border-2 border-dashed border-accent/70 bg-surface/90 px-10 py-8 text-center">
            <FileUp className="size-7 text-accent-text" />
            <p className="text-[0.95rem] font-medium">{t("attach.dropTitle")}</p>
            <p className="text-[0.8rem] text-muted">{t("attach.dropHint")}</p>
          </div>
        </div>
      ) : null}
      <div
        ref={box}
        className={cn(
          "rounded-[calc(var(--radius)+3px)] border border-border-strong bg-surface",
          "transition-[border-color,box-shadow] duration-200 ease-out",
          "focus-within:border-accent/70 focus-within:shadow-[0_0_0_3px_var(--accent-soft)]",
        )}
      >
        {attachments.length ? (
          <ul className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto px-2.5 pt-2.5" aria-label={t("attach.list")}>
            {attachments.map((a) => (
              <AttachmentChip
                key={a.id}
                path={a.path}
                kind={a.kind}
                lines={a.lines}
                preview={a.preview}
                onRemove={() => setAttachments((l) => l.filter((x) => x.id !== a.id))}
              />
            ))}
          </ul>
        ) : null}
        {notice || (hasImages && !supportsImages) ? (
          <p className="px-3.5 pt-1.5 text-[0.75rem] text-warn">
            {[notice, hasImages && !supportsImages ? t("attach.noVision") : null].filter(Boolean).join(" · ")}
          </p>
        ) : null}
        <textarea
          ref={ref}
          autoFocus={autoFocus}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          rows={1}
          placeholder={t("composer.placeholder")}
          aria-label={t("composer.placeholder")}
          className="block max-h-[40vh] w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-[0.95rem] leading-relaxed outline-none placeholder:text-faint"
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          <Menu>
            <MenuTrigger asChild>
              <Button size="icon-sm" variant="ghost" aria-label={t("attach.add")} data-tip={t("attach.add")} disabled={reading}>
                <Paperclip className={reading ? "animate-pulse" : undefined} />
              </Button>
            </MenuTrigger>
            <MenuContent side="top" align="start">
              <MenuItem onSelect={() => pick(fileInput.current)}>
                <FileUp /> {t("attach.files")}
              </MenuItem>
              <MenuItem onSelect={() => pick(dirInput.current)}>
                <FolderUp /> {t("attach.folder")}
              </MenuItem>
            </MenuContent>
          </Menu>
          {recordingSupported() ? (
            recording ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={stopDictation}
                aria-label={t("voice.stopDictate")}
                data-tip={t("voice.stopDictate")}
                className="gap-1.5 text-danger tabular-nums"
              >
                <span className="size-2 animate-pulse rounded-full bg-danger" />
                {Math.floor(recSecs / 60)}:{String(recSecs % 60).padStart(2, "0")}
              </Button>
            ) : (
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={() => void startDictation()}
                disabled={transcribing || streaming}
                aria-label={t("voice.dictate")}
                data-tip={t("voice.dictate")}
              >
                {transcribing ? <Loader2 className="animate-spin" /> : <Mic />}
              </Button>
            )
          ) : null}
          {modelSlot}
          {toolsSlot}
          <div className="flex-1" />
          <span className="hidden text-[0.72rem] text-faint md:inline">
            {sendOnEnter ? t("composer.hintEnter") : t("composer.hintCtrlEnter")}
          </span>
          {streaming ? (
            <Button size="icon" variant="outline" onClick={onStop} aria-label={t("composer.stop")} data-tip={t("composer.stop")}>
              <Square className="fill-current" />
            </Button>
          ) : (
            <Button size="icon" variant="accent" disabled={!canSend} onClick={submit} aria-label={t("composer.send")} data-tip={t("composer.send")}>
              <ArrowUp />
            </Button>
          )}
        </div>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length) void add(async () => entriesFromFiles(files));
          }}
        />
        <input
          ref={dirInput}
          type="file"
          hidden
          // Attributs non standard mais supportés par Chromium/WebView2.
          {...{ webkitdirectory: "", directory: "" }}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length) void add(async () => entriesFromFiles(files));
          }}
        />
      </div>
    </>
  );
}
