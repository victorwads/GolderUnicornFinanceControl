import type AssistantModuleTranslation from './base';

const en: AssistantModuleTranslation = {
  speech: {
    title: "Grocery Items",
    howToUseTitle: "How to use",
    intro1: "Speak naturally about groceries you already have and those you still need to buy. The assistant will understand your phrases to add, remove or update items and will separate owned items from your shopping list.",
    intro2: "You can mention the name, expiration, whether it is opened/in use, quantity, how much you paid, where it is stored, etc.",
    examplesTitle: "Examples:",
    examples: [
      "I need to buy eggs and milk",
      "I bought 2 packs of rice",
      "I have 3 packs of pasta in the cabinet",
      "I have ham and cheese opened in the fridge and they will spoil in 3 days",
      "The coffee package expires in 2 months",
      "I have no more beans"
    ],
    micStart: "Start listening",
    micStop: "Stop listening",
    placeholderListeningHasItems: "Feel free to talk",
    placeholderListeningNoItems: "Start speaking",
    placeholderNotListening: "Press the button to speak",
    haveListTitle: "Have",
    toBuyListTitle: "To Buy",
    browserNotSupported: "Browser does not support speech recognition.",
    changeLangTooltip: "Click to change the language",
    tokensUsed: (tokens,price)=>`Used: ${tokens} Tokens, R$ ${price}`
  },
  aiMic: {
    onboarding: {
      info: {
        title: "Speech recognition test",
        p1: "The speech recognition used in the app is native and depends on your device compatibility.",
        p2: "Let’s run a quick test to make sure everything is working."
      },
      lang: {
        title: "Confirm the language",
        p1: "Make sure the app language is correct and that your spoken language matches the one configured on your device."
      },
      verification: {
        title: "Repeat the phrase",
        instructions: "Say the phrase shown below so we can validate the speech recognition.",
        retry: "We could not match it, please try again.",
        success: "Great! Moving on to the next phrase.",
        waiting: "Waiting for you to speak…",
        targetLabel: "Expected phrase",
        transcriptLabel: "Transcript",
        scoreLabel: "Score"
      },
      progress: (passed,target)=>`${passed} of ${target}`,
      success: {
        title: "All set!",
        p1: "Your device is compatible with speech recognition."
      },
      fail: {
        title: "Could not validate",
        p1: "We were not able to confirm speech recognition compatibility right now."
      },
      actions: {
        start: "Start test",
        confirm: "Confirm language",
        back: "Back",
        imDone: "I'm done",
        tryAgain: "Try again",
        close: "Close"
      }
    },
    onboardingCases: ()=>["Testing a transfer of twelve reais from the salary account into savings.","Voice test for the amount R$ 20,00 recorded as a quick expense.","Second test saying only twenty reais to see if it works without the symbol.","Say transfer twelve BRL to the reserve account to confirm currency code handling.","Request moving fifty USD from checking to the travel fund and confirm the USD keyword.","Try adding a debit of thirty euros to groceries to observe multi-currency support.","Dictate logging a seventy-five dollar cash withdrawal with note ATM B3 to check amount plus note.","Pronounce pay the USB subscription and watch for confusion with USD.","Say register a reimbursement of one hundred twenty Mexican pesos to cover foreign currencies.","Speak search accounts for customer Maria da Silva to stress full name recognition.","Ask show Visa corporate card limit in BRL mixing languages on purpose.","Command generate a report comparing credit versus debit totals for April to test reporting.","Try mark invoice two zero four five as paid in dollars to validate spoken digits.","Say capture recurring payment of R$ 99,90 for Spotify to verify decimal amounts.","Experiment with convert two hundred BRL to USD and log the difference to stress conversions."]
  },
  assistant: {
    onboarding: {
      title: "Start with the finance assistant",
      description: "Let the assistant walk you through the initial setup and tailor the experience for you.",
      microRequirement: "We will first verify your microphone to ensure everything works properly.",
      start: "Start now",
      dismiss: "Don’t show again"
    },
    voiceOverlay: {
      userLabel: "you:",
      assistantLabel: "assistant:",
      infoLabel: "info:",
      setupModeTitle: "Setup assistant",
      setupModeDescription: "I am guiding you through the first setup steps.",
      listeningPlaceholder: "Speaking...",
      inputPlaceholder: "Type your message here...",
      continuePrompt: "Reply with your microphone or type to continue.",
      closeLabel: "finish"
    },
    provider: {
      title: "AI provider",
      subtitle: "Who answers and who pays for the assistant",
      appName: "App default",
      appDescription: "Ready to use, with a monthly usage limit.",
      anthropicName: "Anthropic, with your key",
      anthropicDescription: "Uses Claude models through your Anthropic account.",
      notice: "The cost is charged to your Anthropic account, and the app limit does not apply. The conversation texts and the data the assistant looks up will be sent to Anthropic.",
      keyLabel: "Anthropic API key",
      keyHelp: "The key stays only on this device, encrypted with your password, and is erased when you sign out. Prefer a key created only for this app, tied to a workspace and with a spending limit.",
      getKey: "Create a key at Anthropic",
      testAndSave: "Test and save",
      test: "Test key",
      testing: "Testing...",
      remove: "Remove key",
      keyReady: "Key saved on this device.",
      keySaved: "The key worked and was saved on this device.",
      keyWorks: "The key is working.",
      keyRemoved: "Key removed. The assistant is back to the app's default provider.",
      encryptionRequired: "The key could not be protected with your encryption password, so it was not saved. Enter the password again and retry.",
      modelLabel: "Model",
      modelPlaceholder: "Choose a model",
      modelHelp: "Prices vary between models. See Anthropic's price list.",
      usageTitle: "Usage with your key",
      usage: ({ requests, input, cached, output }) => `${requests} requests, ${input} input tokens (${cached} cached), ${output} output tokens`,
      usageEmpty: "No usage recorded.",
      usageHelp: "The amount charged is shown in the Anthropic Console.",
      responseCut: "The response was cut before the end, and nothing in it was executed. Ask to continue or split the request.",
      responseRefused: "The model refused this request. Try explaining it another way.",
      responseEmpty: "The model did not answer. Send the message again.",
      errors: {
        missing_key: "Your Anthropic key is missing. Add it in Settings, or go back to the app's default provider.",
        unreadable_key: "Your Anthropic key could not be opened with the current password. Enter it again in Settings.",
        missing_model: "Choose an Anthropic model in Settings.",
        invalid_key: "Anthropic refused the key. Check that it is correct and active.",
        browser_blocked: "Your Anthropic organization does not allow direct use from a browser. The key may be right, but it does not work in this app.",
        permission: "This key does not have permission for this action. Check its access in the Anthropic Console.",
        billing: "There is a payment problem in your Anthropic account. Check your credits in the Console.",
        spend_limit: "Your Anthropic account reached its spending limit. Access returns when the limit is renewed or raised in the Console.",
        rate_limit: "Too many requests in a short time in your Anthropic account. Wait a little and send it again.",
        overloaded: "Anthropic is overloaded or unavailable. Wait a little and send it again.",
        model_unavailable: "The chosen model is not available for your account. Choose another one in Settings.",
        conversation_too_long: "The conversation is too long for the model. Start a new one.",
        invalid_request: "Anthropic did not accept the request. It may be the account's spending limit or a key without a workspace. Check the Console.",
        network: "Could not connect to Anthropic. Check your internet and try again.",
        unknown: "Something went wrong while talking to Anthropic. Send the message again.",
      },
    },
    voiceRuntime: {
      speakError: "Error speaking the message",
      processError: "Error processing assistant command",
      tokenUsageTitle: "Token Usage",
      askUserTitle: "Question for the user",
      askUserHint: "Reply with your microphone to continue.",
      warningsTitle: "Warnings",
      callsHistoryTitle: "Calls History"
    }
  }
};

export default en;
