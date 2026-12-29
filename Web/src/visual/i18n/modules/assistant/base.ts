import type { Translation } from "../../core/types";

export default interface AssistantModuleTranslation extends Translation {
  speech: {
    title: string;
    howToUseTitle: string;
    intro1: string;
    intro2: string;
    examplesTitle: string;
    examples: string[];
    micStart: string;
    micStop: string;
    placeholderListeningHasItems: string;
    placeholderListeningNoItems: string;
    placeholderNotListening: string;
    haveListTitle: string;
    toBuyListTitle: string;
    browserNotSupported: string;
    changeLangTooltip: string;
    tokensUsed: (tokens: number, price: string) => string;
  };
  aiMic: {
    onboarding: {
      info: {
        title: string;
        p1: string;
        p2: string;
      };
      lang: {
        title: string;
        p1: string;
      };
      verification: {
        title: string;
        instructions: string;
        retry: string;
        success: string;
        waiting: string;
        targetLabel: string;
        transcriptLabel: string;
        scoreLabel: string;
      };
      progress: (passed: number, target: number) => string;
      success: {
        title: string;
        p1: string;
      };
      fail: {
        title: string;
        p1: string;
      };
      actions: {
        start: string;
        confirm: string;
        back: string;
        imDone: string;
        tryAgain: string;
        close: string;
      };
    };
    onboardingCases: () => string[];
  };
  assistant: {
    onboarding: {
      title: string;
      description: string;
      microRequirement: string;
      start: string;
      dismiss: string;
    };
    voiceOverlay: {
      userLabel: string;
      assistantLabel: string;
      infoLabel: string;
      setupModeTitle: string;
      setupModeDescription: string;
      listeningPlaceholder: string;
      inputPlaceholder: string;
      continuePrompt: string;
      closeLabel: string;
    };
    provider: {
      title: string;
      subtitle: string;
      appName: string;
      appDescription: string;
      anthropicName: string;
      anthropicDescription: string;
      notice: string;
      keyLabel: string;
      keyHelp: string;
      getKey: string;
      testAndSave: string;
      test: string;
      testing: string;
      remove: string;
      keyReady: string;
      keySaved: string;
      keyWorks: string;
      keyRemoved: string;
      encryptionRequired: string;
      modelLabel: string;
      modelPlaceholder: string;
      modelHelp: string;
      usageTitle: string;
      usage: (amounts: { requests: string; input: string; cached: string; output: string }) => string;
      usageEmpty: string;
      usageHelp: string;
      responseCut: string;
      responseRefused: string;
      responseEmpty: string;
      errors: {
        missing_key: string;
        unreadable_key: string;
        missing_model: string;
        invalid_key: string;
        browser_blocked: string;
        permission: string;
        billing: string;
        spend_limit: string;
        rate_limit: string;
        overloaded: string;
        model_unavailable: string;
        conversation_too_long: string;
        invalid_request: string;
        network: string;
        unknown: string;
      };
    };
    voiceRuntime: {
      speakError: string;
      processError: string;
      tokenUsageTitle: string;
      askUserTitle: string;
      askUserHint: string;
      warningsTitle: string;
      callsHistoryTitle: string;
    };
  };
}
