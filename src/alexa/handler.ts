import {
  ErrorHandler,
  HandlerInput,
  RequestHandler,
  SkillBuilders,
} from "ask-sdk-core";
import { Intent, Response } from "ask-sdk-model";
import { ConversationMessage } from "../ai/provider";
import { respondToTurn } from "../conversation/orchestrator";
import { BackgroundExecutionContext, createJobId, JobStore } from "../conversation/jobs";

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

function createLaunchRequestHandler(jobStore?: JobStore): RequestHandler {
  return {
    canHandle(input) {
      return input.requestEnvelope.request.type === "LaunchRequest";
    },
    async handle(input) {
      input.attributesManager.setSessionAttributes({ messages: [] });
      const userId = (input.requestEnvelope as any).context?.System?.user?.userId as string | undefined;
      const completed = jobStore && userId
        ? await jobStore.takeCompleted(userId, Date.now())
        : undefined;
      if (completed) {
        const result = completed.status === "failed"
          ? localized(input.requestEnvelope.request.locale, "Your earlier request couldn't be completed. Please try it again.", "Não consegui concluir seu pedido anterior. Tente novamente.")
          : (completed.result ?? localized(input.requestEnvelope.request.locale, "Your earlier request finished without a result.", "Seu pedido anterior terminou sem resultado."));
        input.attributesManager.setSessionAttributes({ messages: [{ role: "assistant", content: result }] });
        return elicitUtterance(input, result);
      }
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
}

function createConversationIntentHandler(
  jobStore?: JobStore,
  executionContext?: BackgroundExecutionContext,
): RequestHandler {
  return {
  canHandle(input) {
    return (
      input.requestEnvelope.request.type === "IntentRequest" &&
      input.requestEnvelope.request.intent.name === "ConversationIntent"
    );
  },
  async handle(input) {
    const userText = getUtterance(input);
    const locale = input.requestEnvelope.request.locale ?? "en-US";
    const userId = (input.requestEnvelope as any).context?.System?.user?.userId as string | undefined;
    try {
      const delivered = jobStore && userId
        ? await jobStore.takeCompleted(userId, Date.now())
        : undefined;
      if (!userText) {
        if (!delivered) return elicitUtterance(input, localized(locale, "I didn't catch that. What would you like to say?", "Não entendi. O que você gostaria de dizer?"));
        const resultText = delivered.status === "failed"
          ? localized(locale, "Your earlier request couldn't be completed. Please try again.", "Não consegui concluir seu pedido anterior. Tente novamente.")
          : (delivered.result ?? localized(locale, "Your earlier request finished without a result.", "Seu pedido anterior terminou sem resultado."));
        return elicitUtterance(input, resultText);
      }
      if (delivered) {
        const completedText = delivered.status === "failed"
          ? localized(locale, "Your earlier request couldn't be completed. Please try it again.", "Não consegui concluir seu pedido anterior. Tente novamente.")
          : (delivered.result ?? localized(locale, "Your earlier request finished without a result.", "Seu pedido anterior terminou sem resultado."));
        const conversationContext = [
          ...getSessionMessages(input),
          { role: "assistant", content: completedText } satisfies ConversationMessage,
        ].slice(-8);
        input.attributesManager.setSessionAttributes({ messages: conversationContext });
        const priorResult = delivered.status === "failed"
          ? localized(locale, "Your earlier request couldn't be completed. Please try it again. ", "Não consegui concluir seu pedido anterior. Tente novamente. ")
          : `${localized(locale, "Your earlier result is", "O resultado anterior é")}: ${completedText}. `;
        const acknowledgement = localized(
          locale,
          "I have your new request and will work on it now.",
          "Recebi seu novo pedido e vou trabalhar nele agora.",
        );
        if (jobStore && executionContext && userId) {
          const taskId = createJobId();
          await jobStore.create({ id: taskId, userId, status: "pending", createdAt: Date.now(), expiresAt: Date.now() + 86_400_000 });
          const work = respondToTurn(conversationContext, userText, locale, input.requestEnvelope.request.requestId)
            .then(async (result) => { await jobStore.finish(taskId, result.text, false); })
            .catch(async (error) => {
              console.error("Background conversation task failed", {
                taskId,
                requestId: input.requestEnvelope.request.requestId,
                ...getErrorDetails(error),
              });
              await jobStore.finish(taskId, localized(locale, "I couldn't complete that request. Please try again.", "Não consegui concluir esse pedido. Tente novamente."), true);
            });
          executionContext.waitUntil(work);
        } else {
          const result = await respondToTurn(getSessionMessages(input), userText, locale, input.requestEnvelope.request.requestId);
          input.attributesManager.setSessionAttributes({ messages: result.messages });
          return elicitUtterance(input, `${priorResult}${result.text}`);
        }
        return elicitUtterance(input, `${priorResult}${acknowledgement}`);
      }

      console.info("Alexa conversation intent matched", {
        requestId: input.requestEnvelope.request.requestId,
        intentName: (input.requestEnvelope.request as any).intent?.name,
        utteranceLength: userText.length,
      });
      if (!jobStore || !executionContext || !userId) {
        const result = await respondToTurn(getSessionMessages(input), userText, locale, input.requestEnvelope.request.requestId);
        input.attributesManager.setSessionAttributes({ messages: result.messages });
        return elicitUtterance(input, result.text);
      }

      const taskId = createJobId();
      await jobStore.create({ id: taskId, userId, status: "pending", createdAt: Date.now(), expiresAt: Date.now() + 86_400_000 });
      const work = respondToTurn(getSessionMessages(input), userText, locale, input.requestEnvelope.request.requestId)
        .then(async (result) => { await jobStore.finish(taskId, result.text, false); })
        .catch(async (error) => {
          console.error("Background conversation task failed", {
                taskId,
                requestId: input.requestEnvelope.request.requestId,
                ...getErrorDetails(error),
              });
          await jobStore.finish(taskId, localized(locale, "I couldn't complete that request. Please try again.", "Não consegui concluir esse pedido. Tente novamente."), true);
        });
      executionContext.waitUntil(work);
      const quick = await Promise.race([
        work.then(() => "finished" as const),
        new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), 2_000)),
      ]);
      if (quick === "finished") {
        const completed = await jobStore.takeCompleted(userId, Date.now());
        if (completed) {
          const answer = completed.status === "failed"
            ? localized(locale, "I couldn't complete that request. Please try again.", "Não consegui concluir esse pedido. Tente novamente.")
            : (completed.result ?? localized(locale, "Your request finished without a result.", "Seu pedido terminou sem resultado."));
          input.attributesManager.setSessionAttributes({ messages: [
            ...getSessionMessages(input),
            { role: "user", content: userText },
            { role: "assistant", content: answer },
          ].slice(-8) });
          return elicitUtterance(input, answer);
        }
      }
      input.attributesManager.setSessionAttributes({ messages: [...getSessionMessages(input), { role: "user", content: userText }] });
      return elicitUtterance(input, localized(
        locale,
        "I’m working on that. Ask me again in a moment for the result.",
        "Estou trabalhando nisso. Pergunte novamente daqui a pouco para receber o resultado.",
      ));
    } catch (error) {
      console.error("AI conversation response failed", {
        requestId: input.requestEnvelope.request.requestId,
        ...getErrorDetails(error),
      });
      return elicitUtterance(input, localized(
        locale,
        "Your request reached Jarvis, but the AI service didn't respond. Please try again.",
        "Seu pedido chegou ao Jarvis, mas o serviço de IA não respondeu. Tente novamente.",
      ));
    }
  },
};
}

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

function createSkillBuilder(jobStore?: JobStore, executionContext?: BackgroundExecutionContext) {
return SkillBuilders.custom()
  .addRequestHandlers(
    createLaunchRequestHandler(jobStore),
    createConversationIntentHandler(jobStore, executionContext),
    HelpIntentHandler,
    StopIntentHandler,
    FallbackIntentHandler,
    SessionEndedRequestHandler,
  )
  .addErrorHandlers(ErrorHandlerImpl);
}

export function createSkill(jobStore?: JobStore, executionContext?: BackgroundExecutionContext) {
  return createSkillBuilder(jobStore, executionContext).create();
}

export const skillInstance = createSkill();
export const lambdaHandler = createSkillBuilder().lambda();
