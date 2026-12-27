import {
  ConversationMessage,
  createConversationProvider,
} from "../ai/provider";
import { callTool, discoverTools } from "../mcp/registry";
import { errorFields, logEvent } from "../observability/logger";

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

  logEvent("info", "conversation.turn.started", {
    requestId,
    locale,
    priorMessageCount: priorMessages.length,
    userTextLength: userText.length,
    deadlineMs: TURN_DEADLINE_MS,
  });
  const availableTools = await discoverTools(requestId);
  logEvent("info", "conversation.tools.ready", {
    requestId,
    availableToolCount: availableTools.length,
  });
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
  let providerCompleted = false;

  for (let round = 0; round <= MAX_TOOL_CALLS_PER_TURN; round += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs < 300) break;
    const result = await provider.respond(
      modelMessages,
      locale,
      definitions,
      Math.min(5_000, remainingMs),
      requestId,
    );
    if (!result.toolCalls.length) {
      text = result.text;
      providerCompleted = true;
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
          output = await callTool(registered, args, toolBudget, requestId);
        } catch (error) {
          logEvent("error", "conversation.tool.failed", {
            requestId,
            toolName: call.name,
            ...errorFields(error),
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
          requestId,
        );
        text = final.text ?? "I couldn't complete that request. Please try again.";
        providerCompleted = true;
      }
      break;
    }
  }

  if (!text) text = "I couldn't complete that request. Please try again.";
  logEvent("info", "conversation.turn.completed", {
    requestId,
    elapsedMs: Date.now() - startedAt,
    toolCalls: toolCallCount,
    outcome: providerCompleted ? "completed" : "deadline_or_call_limit",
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
