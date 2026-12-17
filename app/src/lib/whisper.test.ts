import { describe, expect, it, vi } from "vitest";
import {
  getWhisperStatus,
  resetWhisperForTests,
  subscribeWhisper,
  whisperLanguage,
  whisperPhaseLabelKey,
} from "./whisper";

describe("dictée locale Whisper", () => {
  it("associe les langues BCP 47 aux langues Whisper", () => {
    expect(whisperLanguage("fr-FR")).toBe("french");
    expect(whisperLanguage("en-US")).toBe("english");
    expect(whisperLanguage("de")).toBe("german");
    expect(whisperLanguage("")).toBeNull();
    expect(whisperLanguage(null)).toBeNull();
    expect(whisperLanguage("xx-YY")).toBeNull();
  });

  it("expose un état observable et des libellés par phase", () => {
    resetWhisperForTests();
    expect(getWhisperStatus().phase).toBe("idle");
    expect(whisperPhaseLabelKey(getWhisperStatus())).toBe("voice.whisperIdle");

    const spy = vi.fn();
    const off = subscribeWhisper(spy);
    resetWhisperForTests({ phase: "downloading", progress: 0.42, file: "encoder.onnx" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(getWhisperStatus().progress).toBe(0.42);
    expect(whisperPhaseLabelKey(getWhisperStatus())).toBe("voice.whisperDownloading");
    off();
    resetWhisperForTests({ phase: "ready" });
    expect(whisperPhaseLabelKey(getWhisperStatus())).toBe("voice.whisperReady");
    resetWhisperForTests();
  });
});
