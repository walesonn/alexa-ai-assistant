import {
  ErrorHandler,
  HandlerInput,
  RequestHandler,
  SkillBuilders,
} from "ask-sdk-core";
import { Response } from "ask-sdk-model";
import { ConversationMessage } from "../ai/provider";
import { respondToTurn } from "../conversation/orchestrator";

function isBrazilianPortuguese(locale?: string): boolean {
  return locale?.toLowerCase().startsWith("pt-br") ?? false;
}

function localized(locale: string | undefined, english: string, portuguese: string) {
  return isBrazilianPortuguese(locale) ? portuguese : english;
}

const FALLBACK_EN = "Sorry, I couldn't complete that request. Please try again.";
const FALLBACK_PT = "Desculpe, não consegui concluir. Tente novamente.";

function speak(
  handlerInput: HandlerInput,
  text: string,
  shouldEndSession = false,
  repromptText = "What would you like to talk about?",
): Response {
  const response = handlerInput.responseBuilder.speak(text);
  if (shouldEndSession) return response.getResponse();
  return response.reprompt(repromptText).getResponse();
}

function getErrorDetails(error: unknown): { errorName: string; errorCode?: string; status?: number } {
  if (!error || typeof error !== "object") {
    return { errorName: "UnknownError" };
  }

  const value = error as { name?: unknown; code?: unknown; status?: unknown; statusCode?: unknown };
  const status = typeof value.status === "number"
    ? value.status
    : typeof value.statusCode === "number"
      ? value.statusCode
      : undefined;

  return {
    errorName: typeof value.name === "string" ? value.name : "UnknownError",
    ...(typeof value.code === "string" ? { errorCode: value.code } : {}),
    ...(status === undefined ? {} : { status }),
  };
}

function getSessionMessages(handlerInput: HandlerInput): ConversationMessage[] {
  const value = handlerInput.attributesManager.getSessionAttributes().messages;
  if (!Array.isArray(value)) return [];
  return value.filter(
    (message): message is ConversationMessage =>
      message !== null &&
      typeof message === "object" &&
      (message.role === "user" || message.role === "assistant") &&
      typeof message.content === "string",
  );
}

function getUtterance(handlerInput: HandlerInput): string | undefined {
  const slots = (handlerInput.requestEnvelope.request as any).intent?.slots;
  const candidates = [slots?.utterance?.value, slots?.query?.value];
  return candidates.find(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  )?.trim();
}

function getEnglishPracticeTopic(handlerInput: HandlerInput): string | undefined {
  const topic = (handlerInput.requestEnvelope.request as any).intent?.slots?.topic?.value;
  return typeof topic === "string" && topic.trim().length > 0 ? topic.trim() : undefined;
}

const LaunchRequestHandler: RequestHandler = {
  canHandle(input) {
    return input.requestEnvelope.request.type === "LaunchRequest";
  },
  async handle(input) {
    try {
      const result = await respondToTurn(
        [],
        "A user just launched the skill. Greet them briefly and invite them to speak.",
        input.requestEnvelope.request.locale ?? "en-US",
        input.requestEnvelope.request.requestId,
      );
      input.attributesManager.setSessionAttributes({ messages: result.messages });
      return speak(input, result.text);
    } catch (error) {
      console.error("AI launch response failed", {
        requestId: input.requestEnvelope.request.requestId,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      return speak(input, localized(input.requestEnvelope.request.locale, FALLBACK_EN, FALLBACK_PT));
    }
  },
};

const ConversationIntentHandler: RequestHandler = {
  canHandle(input) {
    return (
      input.requestEnvelope.request.type === "IntentRequest" &&
      input.requestEnvelope.request.intent.name === "ConversationIntent"
    );
  },
  async handle(input) {
    const practiceMode = input.attributesManager.getSessionAttributes().englishPractice === true;
    const userText = getUtterance(input);
    if (!userText) {
      return speak(
        input,
        localized(
          input.requestEnvelope.request.locale,
          "I didn't catch that. What would you like to say?",
          "Não entendi. O que você gostaria de dizer?",
        ),
      );
    }

    try {
      console.info("Alexa conversation intent matched", {
        requestId: input.requestEnvelope.request.requestId,
        practiceMode,
        utteranceLength: userText.length,
      });
      const turnText = practiceMode
        ? `Continue the English practice session. The learner said: ${JSON.stringify(userText)}. Speak only in natural English. Evaluate the complete sentence the learner actually said. Never claim a word is missing if it is already present, and do not invent corrections. Correct only real grammar or word-choice errors; ignore punctuation and capitalization. If the sentence is correct, say so briefly. If it needs correction, repeat the learner's full corrected sentence, never just a fragment, then explain the change in one short phrase. Continue with one simple follow-up question and adapt to the learner's level.`
        : userText;
      const result = await respondToTurn(
        getSessionMessages(input),
        turnText,
        input.requestEnvelope.request.locale ?? "en-US",
        input.requestEnvelope.request.requestId,
      );
      input.attributesManager.setSessionAttributes({ messages: result.messages, englishPractice: practiceMode });
      return speak(
        input,
        result.text,
        false,
        practiceMode
          ? "Answer the question, ask me to repeat it, or say stop."
          : "What would you like to talk about?",
      );
    } catch (error) {
      console.error("AI conversation response failed", {
        requestId: input.requestEnvelope.request.requestId,
        ...getErrorDetails(error),
      });
      if (practiceMode) {
        return speak(
          input,
          "I heard your answer, but I couldn't reach my conversation service. Please try again in a moment.",
          false,
          "Try your answer again, ask me to repeat the question, or say stop.",
        );
      }
      return speak(input, localized(input.requestEnvelope.request.locale, FALLBACK_EN, FALLBACK_PT));
    }
  },
};

const EnglishPracticeIntentHandler: RequestHandler = {
  canHandle(input) {
    return (
      input.requestEnvelope.request.type === "IntentRequest" &&
      input.requestEnvelope.request.intent.name === "EnglishPracticeIntent"
    );
  },
  async handle(input) {
    try {
      const topic = getEnglishPracticeTopic(input);
      const result = await respondToTurn(
        getSessionMessages(input),
        `Start an English practice session${topic ? ` about ${JSON.stringify(topic)}` : ""}. Speak only in natural English. Ask me one simple question at a time and wait for my answer. Evaluate the complete sentence I actually say. Never claim a word is missing if it is already present, and do not invent corrections. Correct only real grammar or word-choice errors; ignore punctuation and capitalization. If my sentence is correct, say so briefly. If it needs correction, repeat my full corrected sentence, never just a fragment, then explain the change in one short phrase. Continue with one simple follow-up question and adapt to my level.`,
        input.requestEnvelope.request.locale ?? "en-US",
        input.requestEnvelope.request.requestId,
      );
      input.attributesManager.setSessionAttributes({ messages: result.messages, englishPractice: true });
      return speak(input, result.text);
    } catch (error) {
      console.error("English practice response failed", {
        requestId: input.requestEnvelope.request.requestId,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      return speak(input, FALLBACK_EN);
    }
  },
};

const HelpIntentHandler: RequestHandler = {
  canHandle(input) {
    return (
      input.requestEnvelope.request.type === "IntentRequest" &&
      input.requestEnvelope.request.intent.name === "AMAZON.HelpIntent"
    );
  },
  handle(input) {
    return speak(
      input,
      localized(
        input.requestEnvelope.request.locale,
        "Ask me a question, start an English practice session, or ask for a configured connected service. What would you like to do?",
        "Faça uma pergunta, comece uma sessão de prática de inglês ou peça para eu usar um serviço conectado configurado. O que você gostaria de fazer?",
      ),
    );
  },
};

const StopIntentHandler: RequestHandler = {
  canHandle(input) {
    return (
      input.requestEnvelope.request.type === "IntentRequest" &&
      ["AMAZON.StopIntent", "AMAZON.CancelIntent"].includes(
        input.requestEnvelope.request.intent.name,
      )
    );
  },
  handle(input) {
    return speak(input, localized(input.requestEnvelope.request.locale, "Goodbye.", "Até mais."), true);
  },
};

const FallbackIntentHandler: RequestHandler = {
  canHandle(input) {
    return (
      input.requestEnvelope.request.type === "IntentRequest" &&
      input.requestEnvelope.request.intent.name === "AMAZON.FallbackIntent"
    );
  },
  handle(input) {
    const practiceMode = input.attributesManager.getSessionAttributes().englishPractice === true;
    console.info("Alexa fallback intent matched", {
      requestId: input.requestEnvelope.request.requestId,
      practiceMode,
    });
    return speak(
      input,
      practiceMode
        ? "I didn't catch that. Try a short answer, or say, repeat the question."
        : localized(
            input.requestEnvelope.request.locale,
            "I didn't understand that. Ask me a question or try saying, practice English with me.",
            "Não entendi. Faça uma pergunta ou diga: pratique inglês comigo.",
          ),
    );
  },
};

const SessionEndedRequestHandler: RequestHandler = {
  canHandle(input) {
    return input.requestEnvelope.request.type === "SessionEndedRequest";
  },
  handle(input) {
    return input.responseBuilder.getResponse();
  },
};

const ErrorHandlerImpl: ErrorHandler = {
  canHandle() {
    return true;
  },
  handle(input, error) {
    console.error("Alexa request failed", {
      requestId: input.requestEnvelope.request.requestId,
      errorName: error.name,
    });
    return speak(input, localized(input.requestEnvelope.request.locale, FALLBACK_EN, FALLBACK_PT));
  },
};

const skillBuilder = SkillBuilders.custom()
  .addRequestHandlers(
    LaunchRequestHandler,
    ConversationIntentHandler,
    EnglishPracticeIntentHandler,
    HelpIntentHandler,
    StopIntentHandler,
    FallbackIntentHandler,
    SessionEndedRequestHandler,
  )
  .addErrorHandlers(ErrorHandlerImpl);

export const skillInstance = skillBuilder.create();
export const lambdaHandler = skillBuilder.lambda();
