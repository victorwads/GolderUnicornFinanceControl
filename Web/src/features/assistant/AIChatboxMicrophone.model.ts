import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useSpeechRecognition } from "react-speech-recognition";

import { startListening as startSpeechListening, stopListening as stopSpeechListening } from "../../components/voice/microfone";
import { getAssistantMicrophoneMode } from "./preferences";

export const AUTO_SEND_TIMEOUT = 2500;

type Params = {
  draft: string;
  processing: boolean;
  setDraft: Dispatch<SetStateAction<string>>;
  onAutoSend: () => void;
};

function joinText(typed: string, spoken: string): string {
  return typed && spoken && !/\s$/.test(typed) ? `${typed} ${spoken}` : typed + spoken;
}

export function useAIChatboxMicrophoneModel({ 
  draft, setDraft, onAutoSend, processing
}: Params) {
  const { transcript, resetTranscript, listening } = useSpeechRecognition();
  const [ autoSendProgress, setAutoSendProgress ] = useState(0);
  /** Editing the text means the user wants to review it: only the send button sends it. */
  const [ isReviewing, setIsReviewing ] = useState(false);
  /** Text already in the field before the current transcript, which is added after it. */
  const typedText = useRef("");

  const clearAutoSend = () => setAutoSendProgress(0);

  /** To be called when the message was sent or discarded. */
  const resetInput = () => {
    typedText.current = "";
    setIsReviewing(false);
    clearAutoSend();
    resetTranscript();
  };

  const autoSend = () => {
    clearAutoSend();
    // While processing, the text stays in the field instead of being lost
    if (isReviewing || processing) return;
    onAutoSend();
  }

  // Auto send when user stops talking for a certain time
  useEffect(() => {
    clearAutoSend();
    if (
      getAssistantMicrophoneMode() !== 'live' || !listening || processing || isReviewing || draft.trim() === ''
    ) return;

    const startedAt = Date.now();
    const timer = setInterval(() => {
      const elapsed = Date.now() - startedAt;
      if (elapsed < AUTO_SEND_TIMEOUT) {
        setAutoSendProgress(elapsed / AUTO_SEND_TIMEOUT * 100);
        return;
      }
      clearInterval(timer);
      autoSend();
    }, 100);

    return () => clearInterval(timer);
  }, [draft, listening, processing, isReviewing]);

  // Auto start listening when assistant is open and waiting for answer
  useEffect(() => {
    if (getAssistantMicrophoneMode() !== 'live') return;
    if(processing && !listening) startSpeechListening();
  }, [processing, listening]);

  useEffect(() => {
    // An empty transcript only means that nothing new was said
    if (transcript) setDraft(joinText(typedText.current, transcript));
  }, [transcript]);

  return {
    isListening: listening,
    autoSendProgress,
    clearAutoSend,
    resetInput,
    onManualEdit: (text: string) => {
      typedText.current = text;
      setIsReviewing(text.trim() !== "");
      clearAutoSend();
      // What was said so far is already part of the edited text
      resetTranscript();
      setDraft(text);
    },
    startMicIfLive: () => {
      if (getAssistantMicrophoneMode() !== "live" || listening) return;
      startSpeechListening();
    },
    toggleMic: () => {
      if (getAssistantMicrophoneMode() === "hold") return;
      if (listening) {
        stopSpeechListening();
        if (getAssistantMicrophoneMode() === "click") autoSend();
      } else startSpeechListening();
    },
    startPressMic: () => {
      if (getAssistantMicrophoneMode() !== "hold") return;
      startSpeechListening();
    },
    endPressMic: () => {
      if (getAssistantMicrophoneMode() !== "hold") return;
      stopSpeechListening();
      autoSend();
    },
    stopMic: () => stopSpeechListening()
  };
}
