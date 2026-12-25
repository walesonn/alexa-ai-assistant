import {
  ErrorHandler,
  HandlerInput,
  RequestHandler,
  SkillBuilders,
} from "ask-sdk-core";
import { Intent, Response } from "ask-sdk-model";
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

function emptyConversationIntent(): Intent {
  return {
    name: "ConversationIntent",
    confirmationStatus: "NONE",
    slots: {
      utterance: {
        name: "utterance",
        confirmationStatus: "NONE",
      },
    },
  };
}

function elicitUtterance(handlerInput: HandlerInput, prompt: string): Response {
  return handlerInput.responseBuilder
    .speak(prompt)
    .addElicitSlotDirective("utterance", emptyConversationIntent())
    .getResponse();
}

function getErrorDetails(error: unknown): {
  errorName: string;
  errorCode?: string;
  status?: number;
  errorMessage?: string;
} {
  if (!error || typeof error !== "object") {
    return { errorName: "UnknownError" };
  }

  const value = error as {
    name?: unknown;
    code?: unknown;
    status?: unknown;
    statusCode?: unknown;
    message?: unknown;
  };
  const status = typeof value.status === "number"
    ? value.status
    : typeof value.statusCode === "number"
      ? value.statusCode
      : undefined;
  let message = typeof value.message === "string" ? value.message : undefined;
  if (message) {
    for (const [name, secret] of Object.entries(process.env)) {
      if (/(?:KEY|TOKEN|SECRET)$/i.test(name) && secret) {
        message = message.split(secret).join("[redacted]");
      }
    }
  }

  return {
    errorName: typeof value.name === "string" ? value.name : "UnknownError",
    ...(typeof value.code === "string" ? { errorCode: value.code } : {}),
    ...(status === undefined ? {} : { status }),
    ...(message ? { errorMessage: message.slice(0, 300) } : {}),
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

const LaunchRequestHandler: RequestHandler = {
  canHandle(input) {
    return input.requestEnvelope.request.type === "LaunchRequest";
  },
  handle(input) {
    input.attributesManager.setSessionAttributes({ messages: [] });
    return elicitUtterance(
      input,
      localized(
        input.requestEnvelope.request.locale,
        "Jarvis is ready. What would you like to tell your AI?",
        "Jarvis está pronto. O que você gostaria de dizer à sua IA?",
      ),
    );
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
      return elicitUtterance(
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
        intentName: (input.requestEnvelope.request as any).intent?.name,
        utteranceLength: userText.length,
      });
      const result = await respondToTurn(
        getSessionMessages(input),
        userText,
        input.requestEnvelope.request.locale ?? "en-US",
        input.requestEnvelope.request.requestId,
      );
      input.attributesManager.setSessionAttributes({ messages: result.messages });
      return elicitUtterance(
        input,
        `${result.text} What would you like to say next?`,
      );
    } catch (error) {
      console.error("AI conversation response failed", {
        requestId: input.requestEnvelope.request.requestId,
        ...getErrorDetails(error),
      });
      return elicitUtterance(
        input,
        localized(
          input.requestEnvelope.request.locale,
          "Your speech reached Jarvis, but the AI service didn't respond. Please try again.",
          "Sua fala chegou ao Jarvis, mas o serviço de IA não respondeu. Tente novamente.",
        ),
      );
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
        "Say anything you want to send to your AI assistant. What would you like to say?",
        "Diga o que quiser enviar ao seu assistente de IA. O que você gostaria de dizer?",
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
    console.info("Alexa fallback intent matched", {
      requestId: input.requestEnvelope.request.requestId,
    });
    return speak(
      input,
      localized(
        input.requestEnvelope.request.locale,
        "Alexa didn't route that speech to Jarvis. Please say it again.",
        "A Alexa não encaminhou essa fala para o Jarvis. Diga novamente, por favor.",
      ),
      false,
      "Say your request again, or say stop.",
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
    HelpIntentHandler,
    StopIntentHandler,
    FallbackIntentHandler,
    SessionEndedRequestHandler,
  )
  .addErrorHandlers(ErrorHandlerImpl);

export const skillInstance = skillBuilder.create();
export const lambdaHandler = skillBuilder.lambda();
