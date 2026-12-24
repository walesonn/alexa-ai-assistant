import {
  ConversationMessage,
  createConversationProvider,
} from "../ai/provider";

const provider = createConversationProvider();
const MAX_CONTEXT_MESSAGES = 8;

export async function respondToTurn(
  priorMessages: ConversationMessage[],
  userText: string,
  locale: string,
): Promise<{ text: string; messages: ConversationMessage[] }> {
  const messages: ConversationMessage[] = [
    ...priorMessages.slice(-MAX_CONTEXT_MESSAGES),
    { role: "user", content: userText },
  ];

  const text = await provider.respond(messages, locale);
  return {
    text,
    messages: [
      ...messages,
      { role: "assistant", content: text } satisfies ConversationMessage,
    ].slice(
      -MAX_CONTEXT_MESSAGES,
    ),
  };
}
