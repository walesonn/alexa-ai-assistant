import {
  ConversationMessage,
  createConversationProvider,
} from "../ai/provider";
import { callTool, discoverTools } from "../mcp/registry";

const provider = createConversationProvider();
const MAX_CONTEXT_MESSAGES = 18;
const MAX_TOOL_CALLS_PER_TURN = 300;
const TURN_DEADLINE_MS = 7_500;

function isHighImpactTool(name: string): boolean {
  return /(unlock|lock|garage|alarm|disarm|door)/i.test(name);
}

export async function respondToTurn(
  priorMessages: ConversationMessage[],
  userText: string,
  locale: string,
  requestId?: string,
): Promise<{ text: string; messages: ConversationMessage[] }> {
  const startedAt = Date.now();
  const deadline = Date.now() + TURN_DEADLINE_MS;
  const messages: ConversationMessage[] = [
    ...priorMessages.slice(-MAX_CONTEXT_MESSAGES),
    { role: "user", content: userText },
  ];

  const availableTools = await discoverTools();
  const definitions = availableTools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.definition.description ?? `Tool ${tool.name}`,
      parameters: tool.definition.inputSchema,
    },
  }));
  const modelMessages: any[] = [...messages];
  let toolCallCount = 0;
  let text: string | undefined;

  for (let round = 0; round <= MAX_TOOL_CALLS_PER_TURN; round += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs < 300) break;
    const result = await provider.respond(
      modelMessages,
      locale,
      definitions,
      Math.min(5_000, remainingMs),
    );
    if (!result.toolCalls.length) {
      text = result.text;
      break;
    }

    const remainingCalls = MAX_TOOL_CALLS_PER_TURN - toolCallCount;
    const calls = result.toolCalls.slice(0, remainingCalls);
    modelMessages.push({
      role: "assistant",
      content: result.text ?? null,
      tool_calls: calls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      })),
    });

    for (const call of calls) {
      toolCallCount += 1;
      const registered = availableTools.find((tool) => tool.name === call.name);
      let output: string;
      if (!registered) {
        output = "Tool request rejected: the tool is unknown or disabled.";
      } else if (isHighImpactTool(call.name)) {
        output = "Tool request rejected: this action requires a confirmation flow that is not enabled.";
      } else {
        try {
          const args: unknown = JSON.parse(call.arguments);
          const toolBudget = deadline - Date.now();
          if (toolBudget < 250) throw new Error("Turn deadline reached");
          output = await callTool(registered, args, toolBudget);
        } catch (error) {
          console.warn("MCP tool execution failed", {
            requestId,
            toolName: call.name,
            errorName: error instanceof Error ? error.name : "UnknownError",
            errorCode: error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code).slice(0, 80) : undefined,
          });
          output = "Tool execution failed because the request was invalid or the service is unavailable.";
        }
      }
      modelMessages.push({ role: "tool", tool_call_id: call.id, content: output });
    }

    if (calls.length < result.toolCalls.length || calls.length === 0) {
      modelMessages.push({
        role: "user",
        content: "Tool call limit reached. Give the user the best concise answer based on the results already available.",
      });
      const finalBudget = deadline - Date.now();
      if (finalBudget >= 300) {
        const final = await provider.respond(
          modelMessages,
          locale,
          [],
          Math.min(5_000, finalBudget),
        );
        text = final.text ?? "I couldn't complete that request. Please try again.";
      }
      break;
    }
  }

  if (!text) text = "I couldn't complete that request. Please try again.";
  console.info("Conversation turn completed", {
    requestId,
    elapsedMs: Date.now() - startedAt,
    toolCalls: toolCallCount,
  });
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
