import OpenAI from "openai";

export interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ConversationProvider {
  respond(messages: ConversationMessage[], locale: string): Promise<string>;
}

export function createConversationProvider(): ConversationProvider {
  const apiKey = process.env.NVIDIA_API_KEY;
  const model =
    process.env.NVIDIA_MODEL ?? "nvidia/nemotron-3.5-super-vl-120b-a12b";
  const baseURL =
    process.env.NVIDIA_BASE_URL ?? "https://integrate.api.nvidia.com/v1";
  let client: OpenAI | undefined;

  return {
    async respond(messages, locale) {
      if (!apiKey) throw new Error("NVIDIA_API_KEY is not configured");
      client ??= new OpenAI({
        apiKey,
        baseURL,
        timeout: 6_500,
        maxRetries: 0,
      });

      const language = locale.toLowerCase().startsWith("pt-br")
        ? "Brazilian Portuguese"
        : "English";
      const response = await client.chat.completions.create({
        model,
        stream: false,
        max_tokens: 256,
        messages: [
          {
            role: "system",
            content: [
              "You are Jarvis, a concise voice assistant speaking through Alexa.",
              `Reply in ${language}. Keep spoken answers brief and natural.`,
              "Do not claim to control devices or use connected services unless a tool result confirms it.",
            ].join(" "),
          },
          ...messages,
        ],
      });

      const text = response.choices[0]?.message.content?.trim();
      if (!text) throw new Error("NVIDIA API returned no text output");
      return text;
    },
  };
}
