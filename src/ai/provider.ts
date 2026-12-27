import OpenAI from "openai";
import { errorFields, logEvent } from "../observability/logger";

export interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ToolCallRequest {
  id: string;
  name: string;
  arguments: string;
}

export interface ProviderResult {
  text?: string;
  toolCalls: ToolCallRequest[];
}

export interface ConversationProvider {
  respond(
    messages: Array<ConversationMessage | Record<string, unknown>>,
    locale: string,
    tools?: Array<Record<string, unknown>>,
    timeoutMs?: number,
    requestId?: string,
  ): Promise<ProviderResult>;
}

export function createConversationProvider(): ConversationProvider {
  const apiKey = process.env.NVIDIA_API_KEY;
  const model =
    process.env.NVIDIA_MODEL ?? "nvidia/nemotron-3.5-super-vl-120b-a12b";
  const baseURL =
    process.env.NVIDIA_BASE_URL ?? "https://integrate.api.nvidia.com/v1";
  let client: OpenAI | undefined;

  return {
    async respond(messages, locale, tools = [], timeoutMs = 6_500, requestId) {
      if (!apiKey) {
        const error = new Error("NVIDIA_API_KEY is not configured");
        logEvent("error", "provider.configuration.invalid", { requestId, reason: "missing_api_key", ...errorFields(error) });
        throw error;
      }
      client ??= new OpenAI({
        apiKey,
        baseURL,
        timeout: 6_500,
        maxRetries: 0,
      });

      const language = locale.toLowerCase().startsWith("pt-br")
        ? "Brazilian Portuguese"
        : "English";
      const startedAt = Date.now();
      logEvent("info", "provider.request.started", {
        requestId,
        model,
        messageCount: messages.length,
        toolDefinitionCount: tools.length,
        timeoutMs,
      });
      let response;
      try {
        response = await client.chat.completions.create({
          model,
          stream: false,
          max_tokens: 32_786,
          ...(tools.length ? { tools: tools as any, tool_choice: "auto" as const } : {}),
          messages: [
            {
              role: "system",
              content: [
                "You are Jarvis, a concise voice assistant speaking through Alexa.",
                `Reply in ${language}. Keep spoken answers brief and natural.`,
                "Do not claim to control devices or use connected services unless a tool result confirms it.",
              ].join(" "),
            },
            ...messages as any[],
          ] as any,
        }, { timeout: timeoutMs, maxRetries: 0 });
      } catch (error) {
        logEvent("error", "provider.request.failed", {
          requestId,
          model,
          durationMs: Date.now() - startedAt,
          ...errorFields(error),
        });
        throw error;
      }

      const message = response.choices[0]?.message;
      const text = message?.content?.trim() || undefined;
      const toolCalls = (message?.tool_calls ?? []).flatMap((call) =>
        call.type === "function"
          ? [{ id: call.id, name: call.function.name, arguments: call.function.arguments }]
          : [],
      );
      if (!text && toolCalls.length === 0) {
        const diagnostic = {
          responseId: response.id,
          model: response.model,
          choices: response.choices.length,
          finishReason: response.choices[0]?.finish_reason ?? null,
          messageRole: message?.role ?? null,
          contentType: message?.content === null
            ? "null"
            : typeof message?.content,
          contentLength: typeof message?.content === "string"
            ? message.content.length
            : null,
          refusalPresent: Boolean(message?.refusal),
          toolCalls: toolCalls.length,
        };
        const error = new Error(
          `NVIDIA API returned no text output: ${JSON.stringify(diagnostic)}`,
        );
        logEvent("error", "provider.response.empty", {
          requestId,
          model: response.model,
          providerRequestId: response.id,
          durationMs: Date.now() - startedAt,
          ...errorFields(error),
        });
        throw error;
      }
      logEvent("info", "provider.request.completed", {
        requestId,
        model: response.model,
        providerRequestId: response.id,
        durationMs: Date.now() - startedAt,
        finishReason: response.choices[0]?.finish_reason ?? null,
        textPresent: Boolean(text),
        toolCallCount: toolCalls.length,
        usage: response.usage ? {
          inputTokens: response.usage.prompt_tokens,
          outputTokens: response.usage.completion_tokens,
          totalTokens: response.usage.total_tokens,
        } : undefined,
      });
      return { text, toolCalls };
    },
  };
}
