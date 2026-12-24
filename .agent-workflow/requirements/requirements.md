# Requirements — Alexa AI voice, MCP, and home control

## Objective

Provide a custom Alexa skill that starts an AI-backed voice conversation, lets the AI use approved tools from connected MCP servers, and controls the user's authorized home devices through a supported home platform or device API.

## Actors

- **User:** invokes the skill, speaks turns, connects MCP services, and authorizes home control.
- **Alexa skill service:** recognizes skill requests and forwards them to the skill endpoint.
- **Skill backend:** manages conversation turns, AI API requests, MCP calls, and home actions.
- **AI API:** generates the welcome and conversational responses and requests tools when appropriate.
- **MCP servers:** expose external capabilities and, through a home adapter, device capabilities.

## Functional requirements

### Skill launch and conversation

- **FR-001 — Invocation:** Provide a custom Alexa skill with localized invocation names, initially “Jarvis assistant” (`en-US`) and “assistente Jarvis” (`pt-BR`). Support Alexa-approved launch phrasing for each locale. Validate exact invocation variants in the Alexa simulator; arbitrary aliases are not guaranteed.
- **FR-002 — Greeting:** On launch, request a welcome response from the configured AI API and have Alexa speak it.
- **FR-003 — Multi-turn conversation:** Keep the skill session open for follow-up turns until the user exits or Alexa ends the session. Send each recognized utterance and applicable session context to the AI API.
- **FR-004 — Skill controls:** Handle stop, cancel, help, session timeout, empty input, and backend failure with clear, concise spoken responses.

### AI and MCP tools

- **FR-005 — Provider adapter:** Keep provider-specific AI API authentication, request format, response format, and tool-call schema behind an adapter.
- **FR-006 — Multiple servers:** Allow operators to configure multiple MCP server connections and discover each server's tools.
- **FR-007 — Tool routing:** Namespace discovered tools, map them to the AI API's supported tool/function-call format, and route each call to its owning MCP server.
- **FR-008 — Tool loop:** When the AI requests a tool, validate and execute the call, send its result to the AI, and continue until a final user-facing answer or a bounded error occurs.
- **FR-009 — Authentication and enablement:** Support authentication per MCP server and allow servers or individual tools to be disabled and credentials revoked.
- **FR-010 — Safe dispatch:** Reject unknown, disabled, malformed, unauthorized, or policy-disallowed tool requests without execution.

### Home control

- **FR-011 — Integration path:** Control devices through an authorized Home Assistant, vendor, or other supported hub/device API. Alexa-app device discovery alone is not assumed to provide this custom skill a general device-control API.
- **FR-012 — Climate actions:** Support an air conditioner's available power, mode, and target-temperature operations.
- **FR-013 — Device resolution:** Resolve spoken friendly names to authorized device IDs. Ask a clarifying question if the device target is ambiguous.
- **FR-014 — Capability checks:** Check device availability, supported modes, and temperature bounds before making a change.
- **FR-015 — State-aware response:** Return the result and observed device state to the AI so it can report success or failure accurately.

### Privacy, security, and operations

- **FR-016 — Secret handling:** Keep AI API keys, MCP credentials, and home-platform tokens on the backend; exclude them from source-controlled configuration, logs, and spoken responses.
- **FR-017 — Least privilege:** Give each integration only the permissions needed for enabled tools and devices.
- **FR-018 — Conversation retention:** Keep context session-scoped by default. Persistent history requires an explicit retention and deletion decision.
- **FR-019 — Diagnostics:** Log request IDs, timings, and redacted error metadata without retaining secrets or unnecessary raw conversation content.
- **FR-020 — Bounded failures:** Use timeouts and bounded retries where safe for AI and MCP calls; return a clear user-facing failure response.
- **FR-021 — High-impact actions:** Require explicit confirmation for later-added high-impact actions such as unlocking a door, unless an approved policy defines another safe behavior.

## Non-functional requirements

- **NFR-001:** Keep tool orchestration bounded by call count, elapsed time, and payload size.
- **NFR-002:** Meet Alexa's skill request lifecycle and the selected AI/MCP providers' limits.
- **NFR-003:** Make failures understandable in speech and distinguish AI, MCP, authorization, and device errors internally.
- **NFR-004:** Make tool discovery and configuration diagnosable without exposing credentials.
- **NFR-005:** Support revocation of connected MCP and home-platform credentials.

## Acceptance criteria

- **AC-001:** A supported invocation launches the skill and speaks an AI-generated greeting.
- **AC-002:** Multiple turns in an active skill session reach the AI API and receive spoken answers.
- **AC-003:** The AI can request an enabled MCP tool; the backend executes it, supplies the result to the AI, and Alexa speaks the resulting answer.
- **AC-004:** Disabled, unknown, malformed, or unauthorized tool requests are rejected without execution.
- **AC-005:** A clear request such as “turn on the living room AC and set it to 24 degrees” controls the intended authorized device when supported and reports its observed state.
- **AC-006:** Ambiguous device names or unsupported settings cause clarification or a clear failure response without guessing.
- **AC-007:** Stop/cancel ends the session cleanly; timeouts and provider/device failures produce understandable responses.
- **AC-008:** Credentials are absent from logs, source files, and skill responses.

## Initial release exclusions

- Replacing Alexa's built-in assistant for requests outside the explicitly launched skill.
- Unrestricted access to arbitrary MCP servers without operator configuration and authorization.
- Automatically controlling every device visible in the Alexa app without an underlying service integration.
- Persistent long-term memory, voice biometrics, and high-impact device operations.
- Public multi-user distribution unless explicitly selected.

## Inputs needed before implementation

1. AI API/provider and model. **Selected:** NVIDIA's OpenAI-compatible hosted API with `nvidia/nemotron-3.5-super-vl-120b-a12b` as the initial model. The originally intended `nvidia/nemotron-3-super-120b-a12b` free endpoint is deprecated.
2. Home platform and AC brand/model, including supported climate operations.
3. Alexa locale/marketplace and final invocation name. **Initial implementation:** `en-US` and `pt-BR`, with “Jarvis assistant” and “assistente Jarvis”.
4. Private personal skill or public/multi-user distribution. **Selected:** private personal skill.
5. Initial MCP servers and their authentication methods.
6. Whether conversation history should persist across sessions and, if so, its retention period. **Initial implementation:** session-only; no cross-session history.
