import { describe, expect, it } from "vitest";
import { blobToBase64, pickRecorderMime, recordingSupported, speak, speechSupported, stopSpeaking } from "./voice";

describe("voix", () => {
  it("encode un blob audio en base64 standard", async () => {
    const blob = new Blob([new Uint8Array([72, 101, 108, 108, 111])], { type: "audio/webm" });
    expect(await blobToBase64(blob)).toBe("SGVsbG8=");
    const empty = new Blob([], { type: "audio/webm" });
    expect(await blobToBase64(empty)).toBe("");
  });

  it("détecte les capacités sans planter dans un environnement sans micro", () => {
    expect(typeof pickRecorderMime()).toBe("string");
    expect(typeof recordingSupported()).toBe("boolean");
    expect(typeof speechSupported()).toBe("boolean");
  });

  it("ne lève pas d'erreur si la synthèse vocale est absente", async () => {
    await expect(speak("bonjour")).resolves.toBe(false);
    expect(() => stopSpeaking()).not.toThrow();
  });
});
