/**
 * Carte « Lu » d'un fichier joint (à la Claude Code) : chemin, nombre de
 * lignes, contenu numéroté repliable ; vignette pour les images.
 */
import { ChevronDown, FileText, Folder, ImageIcon, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ContentBlock } from "@/lib/contract";
import { parseFileBlock } from "@/lib/attachments";
import { cn } from "@/lib/utils";

const PREVIEW_LINES = 400;

export function FileCard({ block, onRemove }: { block: ContentBlock; onRemove?: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  if (block.type === "image" && block.source.type === "base64") {
    const src = `data:${block.source.media_type};base64,${block.source.data}`;
    return (
      <div className="group/att relative">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="block overflow-hidden rounded-[var(--radius)] border border-border"
          aria-label={t("attach.image")}
        >
          <img src={src} alt="" className={cn("object-cover", open ? "max-h-96 max-w-full" : "size-16")} />
        </button>
        {onRemove ? <RemoveBtn onClick={onRemove} /> : null}
      </div>
    );
  }
  if (block.type !== "text") return null;
  const file = parseFileBlock(block.text);
  if (!file) return null;
  const name = file.path.split(/[\\/]/).pop() ?? file.path;
  const dir = file.path.slice(0, file.path.length - name.length);
  const lines = file.text.split("\n");
  const shown = lines.slice(0, PREVIEW_LINES);

  return (
    <div className="group/att relative w-full min-w-0 rounded-[var(--radius)] border border-border bg-surface text-left">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-[0.8rem] text-muted hover:text-fg"
        title={file.path}
      >
        <FileText className="size-3.5 shrink-0 text-accent-text" />
        <span className="shrink-0 font-medium text-fg">{t("attach.read")}</span>
        <span className="min-w-0 truncate font-mono">
          <span className="text-faint">{dir}</span>
          {name}
        </span>
        <span className="ml-auto shrink-0 text-[0.72rem] text-faint tabular-nums">
          {t("attach.lines", { count: file.lines })}
        </span>
        <ChevronDown className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="max-h-96 overflow-auto border-t border-border">
          <table className="w-full border-collapse font-mono text-[0.76rem] leading-relaxed">
            <tbody>
              {shown.map((l, i) => (
                <tr key={i}>
                  <td className="w-10 pr-2 pl-2 text-right align-top text-faint select-none">{i + 1}</td>
                  <td className="pr-3 whitespace-pre text-muted">{l || " "}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {lines.length > PREVIEW_LINES ? (
            <p className="px-3 py-1.5 text-[0.72rem] text-faint">
              {t("attach.more", { count: lines.length - PREVIEW_LINES })}
            </p>
          ) : null}
        </div>
      ) : null}
      {onRemove ? <RemoveBtn onClick={onRemove} /> : null}
    </div>
  );
}

function RemoveBtn({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t("attach.remove")}
      title={t("attach.remove")}
      className="absolute -top-1.5 -right-1.5 hidden rounded-full border border-border bg-surface-2 p-0.5 text-muted group-hover/att:block hover:text-fg focus-visible:block"
    >
      <X className="size-3" />
    </button>
  );
}

/** Puce compacte dans le composer (avant envoi). */
export function AttachmentChip({
  path,
  kind,
  lines,
  preview,
  onRemove,
}: {
  path: string;
  kind: "file" | "image";
  lines?: number;
  preview?: string;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const name = path.split(/[\\/]/).pop() ?? path;
  return (
    <li
      className="group/att relative flex max-w-56 items-center gap-1.5 rounded-[var(--radius)] border border-border bg-surface-2 py-1 pr-2 pl-1.5 text-[0.76rem]"
      title={path}
    >
      {kind === "image" && preview ? (
        <img src={preview} alt="" className="size-6 rounded object-cover" />
      ) : kind === "image" ? (
        <ImageIcon className="size-3.5 text-accent-text" />
      ) : path.includes("/") ? (
        <Folder className="size-3.5 shrink-0 text-accent-text" />
      ) : (
        <FileText className="size-3.5 shrink-0 text-accent-text" />
      )}
      <span className="min-w-0 truncate font-mono">{name}</span>
      {lines !== undefined ? <span className="shrink-0 text-faint tabular-nums">{t("attach.lines", { count: lines })}</span> : null}
      <RemoveBtn onClick={onRemove} />
    </li>
  );
}
