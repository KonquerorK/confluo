import { beforeEach, describe, expect, it } from "vitest";
import { api } from "./api";
import type { ChatChunkEvent, ChatDoneEvent, ChatTitleEvent } from "./contract";
import { mockListen, resetMock } from "./mock";
import { activePath } from "./tree";

function collect() {
  const chunks: ChatChunkEvent[] = [];
  const titles: ChatTitleEvent[] = [];
  let resolveDone: (e: ChatDoneEvent) => void = () => {};
  const done = new Promise<ChatDoneEvent>((r) => (resolveDone = r));
  const offs = [
    mockListen("chat:chunk", (e) => chunks.push(e)),
    mockListen("chat:done", (e) => resolveDone(e)),
    mockListen("chat:title", (e) => titles.push(e)),
  ];
  return { chunks, titles, done, off: () => offs.forEach((f) => f()) };
}

describe("backend simulé", () => {
  beforeEach(() => resetMock({ delay: 0 }));

  it("send_message émet thinking puis texte, usage, finish et chat:done", async () => {
    const ev = collect();
    const conv = await api.createConversation("demo/echo-large");
    const res = await api.sendMessage({ conversationId: conv.id, parentId: null, text: "Bonjour", model: "demo/echo-large" });
    expect(res.assistantMessage.status).toBe("streaming");
    expect(res.assistantMessage.parentId).toBe(res.userMessage.id);

    const done = await ev.done;
    ev.off();
    expect(done.status).toBe("complete");
    expect(done.messageId).toBe(res.assistantMessage.id);
    const types = ev.chunks.map((c) => c.chunk.type);
    expect(types[0]).toBe("thinking_delta");
    expect(types).toContain("text_delta");
    expect(types.indexOf("thinking_delta")).toBeLessThan(types.indexOf("text_delta"));
    expect(types.slice(-2)).toEqual(["usage", "finish"]);
    expect(ev.titles[0]?.title).toBe("Bonjour");

    const detail = await api.getConversation(conv.id);
    const last = activePath(detail.messages, detail.activeLeafId).at(-1);
    expect(last?.status).toBe("complete");
    expect(last?.content.some((b) => b.type === "text" && b.text.includes("Bonjour"))).toBe(true);
  });

  it("stop_generation annule et émet chat:done cancelled", async () => {
    resetMock({ delay: 5 });
    const ev = collect();
    const conv = await api.createConversation(null);
    const res = await api.sendMessage({ conversationId: conv.id, parentId: null, text: "long", model: "demo/echo-mini" });
    await api.stopGeneration(res.assistantMessage.id);
    const done = await ev.done;
    ev.off();
    expect(done.status).toBe("cancelled");
  });

  it("regenerate crée une réponse sœur", async () => {
    const conv = await api.createConversation(null);
    const ev = collect();
    const res = await api.sendMessage({ conversationId: conv.id, parentId: null, text: "Q", model: "demo/echo-mini" });
    await ev.done;
    ev.off();
    const ev2 = collect();
    const regen = await api.regenerate({ conversationId: conv.id, userMessageId: res.userMessage.id, model: "demo/echo-large" });
    await ev2.done;
    ev2.off();
    const detail = await api.getConversation(conv.id);
    const siblings = detail.messages.filter((m) => m.parentId === res.userMessage.id);
    expect(siblings.map((m) => m.id)).toEqual([res.assistantMessage.id, regen.assistantMessage.id]);
    expect(detail.activeLeafId).toBe(regen.assistantMessage.id);
  });

  it("renvoie des erreurs structurées", async () => {
    const conv = await api.createConversation(null);
    await expect(
      api.sendMessage({ conversationId: conv.id, parentId: null, text: "x", model: "inconnu/m" }),
    ).rejects.toMatchObject({ code: "model_not_found" });
    await expect(api.getConversation("nope")).rejects.toMatchObject({ code: "not_found" });
  });

  it("ne renvoie jamais la clé API d'un provider", async () => {
    const saved = await api.saveProvider({
      config: { id: "groq", kind: "openai_compatible", displayName: "Groq", baseUrl: "https://api.groq.com/openai/v1", headers: {}, enabled: true, local: false },
      apiKey: "sk-secret",
    });
    expect(saved.hasApiKey).toBe(true);
    expect(JSON.stringify(await api.listProviders())).not.toContain("sk-secret");
  });

  it("recherche, épingle, renomme et exporte", async () => {
    const conv = await api.createConversation(null);
    const ev = collect();
    await api.sendMessage({ conversationId: conv.id, parentId: null, text: "recette de crêpes", model: "demo/echo-mini" });
    await ev.done;
    ev.off();
    await api.renameConversation(conv.id, "Crêpes");
    await api.setPinned(conv.id, true);
    const found = await api.listConversations("crêpes");
    expect(found[0]).toMatchObject({ title: "Crêpes", pinned: true });
    expect(await api.listConversations("introuvable")).toHaveLength(0);
    expect(await api.exportConversation(conv.id, "markdown")).toContain("# Crêpes");
    expect(JSON.parse(await api.exportConversation(conv.id, "json")).messages).toHaveLength(2);
  });
});
