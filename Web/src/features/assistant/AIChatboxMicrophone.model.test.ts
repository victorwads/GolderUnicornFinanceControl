import { useState } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const speech = vi.hoisted(() => ({ transcript: "", listening: true, resetTranscript: () => {} }));
const mode = vi.hoisted(() => ({ current: "live" }));
vi.mock("react-speech-recognition", () => ({ useSpeechRecognition: () => ({ ...speech }) }));
vi.mock("../../components/voice/microfone", () => ({ startListening: vi.fn(), stopListening: vi.fn() }));
vi.mock("./preferences", () => ({ getAssistantMicrophoneMode: () => mode.current }));

import { AUTO_SEND_TIMEOUT, useAIChatboxMicrophoneModel } from "./AIChatboxMicrophone.model";

const onAutoSend = vi.fn();
function setup() {
  const hook = renderHook(({ processing }) => {
    const [draft, setDraft] = useState("");
    return { draft, ...useAIChatboxMicrophoneModel({ draft, setDraft, processing, onAutoSend }) };
  }, { initialProps: { processing: false } });
  const say = (transcript: string, processing = false) => {
    speech.transcript = transcript;
    hook.rerender({ processing });
  };
  const wait = () => act(() => { vi.advanceTimersByTime(AUTO_SEND_TIMEOUT + 200); });
  return { ...hook, say, wait };
}

beforeEach(() => {
  vi.useFakeTimers();
  onAutoSend.mockClear();
  mode.current = "live";
  Object.assign(speech, { transcript: "", listening: true, resetTranscript: () => { speech.transcript = ""; } });
});
afterEach(() => vi.useRealTimers());

describe("automatic send", () => {
  it("sends once after the user stops talking", () => {
    const { say, wait } = setup();
    say("gastei 50");
    wait();
    wait();
    expect(onAutoSend).toHaveBeenCalledTimes(1);
  });

  it("is cancelled by an edit, even if the user keeps talking", () => {
    const { result, say, wait } = setup();
    say("gastei 50");
    act(() => result.current.onManualEdit("gastei 60"));
    wait();
    say("no mercado");
    wait();
    expect(onAutoSend).not.toHaveBeenCalled();
    expect(result.current.autoSendProgress).toBe(0);
  });

  it("works again in the next message", () => {
    const { result, say, wait } = setup();
    act(() => result.current.onManualEdit("editado"));
    act(() => result.current.resetInput());
    say("nova mensagem");
    wait();
    expect(onAutoSend).toHaveBeenCalledTimes(1);
  });

  it("does not send an edited text when the button is released", () => {
    mode.current = "hold";
    const { result } = setup();
    act(() => result.current.onManualEdit("editado"));
    act(() => result.current.endPressMic());
    expect(onAutoSend).not.toHaveBeenCalled();
  });

  it("keeps what was said while the assistant was busy and sends it later", () => {
    const { result, say, wait } = setup();
    say("mais uma coisa", true);
    wait();
    expect(onAutoSend).not.toHaveBeenCalled();
    expect(result.current.draft).toBe("mais uma coisa");
    say("mais uma coisa", false);
    wait();
    expect(onAutoSend).toHaveBeenCalledTimes(1);
  });
});

describe("typed text", () => {
  it("is kept when the microphone starts, stops or hears something", () => {
    const { result, rerender, say } = setup();
    act(() => result.current.onManualEdit("comprei pão"));
    speech.listening = false;
    rerender({ processing: false });
    speech.listening = true;
    rerender({ processing: false });
    expect(result.current.draft).toBe("comprei pão");
    say("por 10 reais");
    expect(result.current.draft).toBe("comprei pão por 10 reais");
  });
});
