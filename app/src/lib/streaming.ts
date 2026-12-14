/**
 * Tampon de streaming : les deltas arrivent token par token ; on les
 * accumule puis on les applique en une fois par frame d'affichage
 * (requestAnimationFrame) pour éviter un rendu React par token.
 */
import type { ChatChunk, ContentBlock } from "./contract";

/** Opération de contenu fusionnable (deltas consécutifs du même type). */
export type ContentOp =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "tool"; index: number; id?: string; name?: string; args: string };

/** Bloc `tool_use` en cours de construction : `input` est la chaîne JSON partielle. */
export interface StreamingToolUse {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
  /** Index du tool call dans le flux, pour fusionner les deltas. */
  streamIndex?: number;
}

/** Convertit un chunk en opération de contenu (ou null pour usage / finish). */
export function chunkToOp(chunk: ChatChunk): ContentOp | null {
  switch (chunk.type) {
    case "text_delta":
      return chunk.text ? { kind: "text", text: chunk.text } : null;
    case "thinking_delta":
      return chunk.text ? { kind: "thinking", text: chunk.text } : null;
    case "tool_call_delta":
      return {
        kind: "tool",
        index: chunk.index,
        id: chunk.id,
        name: chunk.name,
        args: chunk.arguments_delta,
      };
    default:
      return null;
  }
}

/** Ajoute une opération à une liste en fusionnant avec la précédente si possible. */
export function pushOp(ops: ContentOp[], op: ContentOp): void {
  const last = ops[ops.length - 1];
  if (last && last.kind === op.kind) {
    if (last.kind === "tool" && op.kind === "tool") {
      if (last.index === op.index) {
        last.args += op.args;
        last.id ??= op.id;
        last.name ??= op.name;
        return;
      }
    } else if (last.kind !== "tool" && op.kind !== "tool") {
      last.text += op.text;
      return;
    }
  }
  ops.push({ ...op });
}

/**
 * Applique des opérations à un contenu (fonction pure : renvoie un nouveau
 * tableau). Le texte est ajouté au dernier bloc du même type s'il termine
 * le contenu, sinon un nouveau bloc est créé : l'ordre est préservé.
 */
export function applyOps(content: readonly ContentBlock[], ops: readonly ContentOp[]): ContentBlock[] {
  const out: ContentBlock[] = content.slice();
  for (const op of ops) {
    const last = out[out.length - 1];
    if (op.kind === "text" || op.kind === "thinking") {
      if (last && last.type === op.kind) {
        out[out.length - 1] = { ...last, text: last.text + op.text };
      } else {
        out.push({ type: op.kind, text: op.text });
      }
      continue;
    }
    const idx = out.findIndex(
      (b) => b.type === "tool_use" && (b as StreamingToolUse).streamIndex === op.index,
    );
    if (idx >= 0) {
      const prev = out[idx] as StreamingToolUse;
      const block: StreamingToolUse = {
        ...prev,
        id: prev.id || op.id || "",
        name: prev.name || op.name || "",
        input: String(prev.input ?? "") + op.args,
      };
      out[idx] = block as ContentBlock;
    } else {
      const block: StreamingToolUse = {
        type: "tool_use",
        id: op.id ?? "",
        name: op.name ?? "",
        input: op.args,
        streamIndex: op.index,
      };
      out.push(block as ContentBlock);
    }
  }
  return out;
}

export type Scheduler = (cb: () => void) => void;

const rafScheduler: Scheduler = (cb) => {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => cb());
  else setTimeout(cb, 16);
};

/**
 * Accumule les opérations par message et appelle `flush` au plus une fois
 * par frame avec l'ensemble des opérations en attente.
 */
export class DeltaBuffer {
  private pending = new Map<string, ContentOp[]>();
  private scheduled = false;

  constructor(
    private readonly onFlush: (batch: Map<string, ContentOp[]>) => void,
    private readonly schedule: Scheduler = rafScheduler,
  ) {}

  push(messageId: string, chunk: ChatChunk): void {
    const op = chunkToOp(chunk);
    if (!op) return;
    let ops = this.pending.get(messageId);
    if (!ops) {
      ops = [];
      this.pending.set(messageId, ops);
    }
    pushOp(ops, op);
    if (!this.scheduled) {
      this.scheduled = true;
      this.schedule(() => this.flush());
    }
  }

  /** Vide immédiatement le tampon (ex. à la fin du flux). */
  flush(): void {
    this.scheduled = false;
    if (this.pending.size === 0) return;
    const batch = this.pending;
    this.pending = new Map();
    this.onFlush(batch);
  }

  get size(): number {
    return this.pending.size;
  }
}
