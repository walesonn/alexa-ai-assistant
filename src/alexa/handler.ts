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
): Response {
  const response = handlerInput.responseBuilder.speak(text);
  if (shouldEndSession) return response.getResponse();
  return response.reprompt("What would you like to talk about?").getResponse();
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
      const practiceMode = input.attributesManager.getSessionAttributes().englishPractice === true;
      const turnText = practiceMode
        ? `Continue the English practice session. The learner said: ${JSON.stringify(userText)}. Speak only in natural English. Gently correct important grammar or word-choice mistakes, briefly explain the correction, then keep the conversation going with one follow-up question. Adapt to the learner's level.`
        : userText;
      const result = await respondToTurn(
        getSessionMessages(input),
        turnText,
        input.requestEnvelope.request.locale ?? "en-US",
        input.requestEnvelope.request.requestId,
      );
      input.attributesManager.setSessionAttributes({ messages: result.messages, englishPractice: practiceMode });
      return speak(input, result.text);
    } catch (error) {
      console.error("AI conversation response failed", {
        requestId: input.requestEnvelope.request.requestId,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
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
        `Start an English practice session${topic ? ` about ${JSON.stringify(topic)}` : ""}. Speak only in natural English. Ask me one simple question at a time and wait for my answer. When I answer, gently correct important grammar or word-choice mistakes, briefly explain the correction, and keep the conversation going with one follow-up question. Adapt to my level.`,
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
    return speak(
      input,
      practiceMode
        ? "I didn't catch that. Try again with a full sentence, a short answer, or a question."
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
