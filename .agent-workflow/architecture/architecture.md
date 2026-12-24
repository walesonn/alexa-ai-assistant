# Architecture — Alexa AI voice, MCP, and home control

## Purpose and scope

This document defines the proposed system architecture for the requirements in [`../requirements/requirements.md`](../requirements/requirements.md). It describes a custom Alexa skill that starts a conversational session with the user's AI API, delegates model-requested tool calls to configured MCP servers, and exposes authorized home-control actions through an integration adapter.

This is a design artifact. It does not authorize implementation, deployment, account linking, or connection of real devices.

## Architecture decision

Use a **standard Alexa Custom Skill** as the voice entry point. Put the AI API integration, MCP client, tool policy, and home-control adapter behind the skill endpoint.

The Alexa+ MCP Toolkit is a separate route: Alexa+ becomes the MCP client for partner-provided add-ons. It does not provide this design's custom skill launch name and backend-owned AI conversation loop.

## Context diagram

```mermaid
flowchart LR
  U[User] <-->|spoken turns| E[Echo / Alexa]
  E <-->|Alexa skill requests and speech responses| S[Custom Alexa Skill]
  S -->|signed request| B[Skill Backend / Orchestrator]
  B <-->|conversation and tool requests| AI[User's AI API]
  B <-->|MCP protocol| M1[Configured MCP Server A]
  B <-->|MCP protocol| M2[Configured MCP Server N]
  B <-->|device API or MCP| H[Home Control Adapter]
  H <-->|authorized calls and state| HA[Home Assistant / Vendor Cloud / Hub]
  HA --> D[Home Devices, including AC]
```

## Container and module design

### 1. Alexa Custom Skill

Responsibilities:

- Own the invocation name, locale, launch behavior, custom interaction model, and skill metadata.
- Deliver each turn to the backend and render backend text as speech.
- Keep the Alexa skill session open for continued turns while Alexa permits it; end it for stop/cancel or session termination.
- Capture open-ended user speech using a strategy supported in the target locale.

Constraints:

- The invocation name is configured in Alexa's skill model. General alias support must not be assumed; verify desired phrases against Alexa invocation rules and the simulator.
- The skill is request/response based. It cannot promise a permanently open microphone or unlimited conversation duration.
- The skill does not hold AI API keys, MCP credentials, or device credentials.

### 2. Skill endpoint and conversation orchestrator

Proposed initial deployment: **TypeScript on AWS Lambda**, subject to repository and runtime review. A public HTTPS endpoint is an alternative if a persistent process or another hosting platform is needed.

Responsibilities:

- Validate incoming Alexa requests and route launch, conversation, help, stop, and cancel requests.
- Create a normalized conversation turn for the AI adapter.
- Manage session-scoped context and bounded AI/tool orchestration.
- Return Alexa-compatible speech, reprompt, and session-end fields.
- Apply request timeouts, payload bounds, idempotency where useful, and redacted logging.

Suggested internal modules:

```text
src/
  alexa/             request verification, routing, response formatting
  conversation/      session context and turn orchestration
  ai/                provider interface and provider adapter
  mcp/               registry, MCP client lifecycle, schema mapping, dispatch
  policy/            user, server, tool, and device authorization
  home/              device abstraction and home-platform adapters
  config/            non-secret configuration and secret references
```

### 3. AI API adapter

Expose a provider-neutral interface similar to:

```ts
interface ConversationProvider {
  respond(input: {
    messages: ConversationMessage[];
    tools: ToolDefinition[];
    requestId: string;
  }): Promise<AIResult>;
}
```

The provider adapter translates messages and tool schemas into the selected AI API's format. It normalizes the provider response into either a final answer or one or more structured tool requests. The adapter never executes tools itself.

### 4. MCP registry, clients, and tool router

Responsibilities:

- Load an explicit set of configured MCP servers and server-specific authentication references.
- Connect using a transport supported by both the MCP server and chosen client implementation. Prefer Streamable HTTP for remote servers when supported.
- Discover tool names, descriptions, and input schemas. Refresh discovery on configured startup/reload or explicit operator action.
- Namespace tool names, for example `calendar.search_events` and `home.set_climate`, so different servers can expose the same original tool name safely.
- Convert only enabled tool schemas to the selected AI provider's tool-call format.
- Validate calls against the discovered schema and allowlist, dispatch to the owning MCP server, normalize results, and return them to the model.
- Enforce maximum tool calls, response bytes, and elapsed time for one Alexa turn.
- Handle server authentication failure, unavailable servers, malformed responses, and revocation.

“Any MCP server” means the backend can onboard multiple compatible servers. Each server still must be explicitly configured, network reachable, authenticated, compatible with the supported MCP transport/specification, and within the selected AI API's schema and tool-count limits. Do not auto-connect to arbitrary model-supplied endpoints.

### 5. Home-control adapter

Expose a narrow tool contract to the model, independent of the specific home platform:

```ts
interface ClimateControl {
  listAuthorizedDevices(): Promise<ClimateDeviceSummary[]>;
  getState(deviceId: string): Promise<ClimateState>;
  setClimate(input: {
    deviceId: string;
    power?: "on" | "off";
    mode?: string;
    targetTemperature?: number;
  }): Promise<ClimateState>;
}
```

The adapter maps friendly names to stable platform IDs, checks authorization and capabilities, validates supported modes and temperature bounds, performs the action, and returns observed post-action state.

**Initial integration selection is open.** Prefer the user's existing Home Assistant instance if the AC is already integrated there. Otherwise use the device manufacturer's cloud API or an existing hub with an authorized control API. The custom skill must not assume that devices visible in the Alexa app are exposed through a general API to that custom skill.

Clarify before execution if multiple devices match. For the initial AC use case, apply validated climate commands and report the observed result. If future tools control locks, garage doors, alarms, or similar devices, add explicit confirmation policy before enabling them.

## Runtime sequence

### Launch and greeting

```mermaid
sequenceDiagram
  actor User
  participant Alexa
  participant Skill as Skill Endpoint
  participant Orchestrator
  participant AI as AI API
  User->>Alexa: Invoke Jarvis assistant / assistente Jarvis
  Alexa->>Skill: LaunchRequest
  Skill->>Orchestrator: startConversation(session)
  Orchestrator->>AI: greeting request + instructions
  AI-->>Orchestrator: welcome text
  Orchestrator-->>Skill: welcome + continue session
  Skill-->>Alexa: speech response, session open
  Alexa-->>User: AI welcome
```

### Conversation and MCP tool call

```mermaid
sequenceDiagram
  actor User
  participant Alexa
  participant Skill as Skill Endpoint
  participant O as Orchestrator
  participant AI as AI API
  participant MCP as MCP Client / Server
  User->>Alexa: Speak a turn
  Alexa->>Skill: Intent/utterance + session data
  Skill->>O: Normalized turn
  O->>AI: Context + enabled tool declarations
  AI-->>O: Tool request
  O->>O: Validate schema, policy, and limits
  O->>MCP: Call namespaced tool
  MCP-->>O: Structured tool result
  O->>AI: Tool result + conversation context
  AI-->>O: Final response
  O-->>Skill: Response text
  Skill-->>Alexa: Speech response, session open
  Alexa-->>User: Spoken answer
```

### Air-conditioner request

1. Model chooses an enabled climate tool and supplies a friendly device name plus requested action/settings.
2. Backend validates tool authorization and arguments.
3. Home adapter resolves the device, checks availability and exposed capabilities, and validates temperature/mode.
4. If resolution is ambiguous or a required setting is unsupported, no command is sent; the backend asks for clarification or reports the constraint.
5. Adapter performs the change and reads or receives resulting state.
6. The structured result returns to the AI API; Alexa speaks a concise, state-based confirmation.

## State and data

### Session context

- Keep the initial release session-scoped; use Alexa session attributes for small state and/or a short-lived backend store if payload limits or turn handling require it.
- Do not persist raw audio.
- Do not persist full transcripts by default.
- If durable history is later approved, associate it with a stable linked user identity, encrypt it, set retention, and provide deletion.

### Configuration and credentials

- Non-secret configuration stores server IDs, display labels, enabled tool names, provider selection, and policy limits.
- Secret storage contains AI API credentials, MCP OAuth/API credentials, and home-platform tokens.
- Logs and configuration exports contain secret references, never credential values.

### Suggested normalized tool result

```json
{
  "ok": true,
  "tool": "home.set_climate",
  "summary": "Living room AC is on in cool mode at 24 C",
  "state": {
    "power": "on",
    "mode": "cool",
    "targetTemperature": 24,
    "temperatureUnit": "C"
  }
}
```

The actual result schema should be adapted to the selected MCP server and AI provider. Do not tell the user an action succeeded unless the device adapter confirms it or clearly reports an accepted-but-not-yet-confirmed state.

## Security and trust boundaries

- Authenticate Alexa requests using the supported ASK SDK or endpoint verification approach.
- Keep provider credentials and integration tokens on the server, preferably in a managed secret store.
- Require explicit operator configuration and per-server authentication for MCP connections.
- Treat MCP tool descriptions, results, and model-generated arguments as untrusted input.
- Never allow model text to select arbitrary network destinations, execute shell commands, or bypass tool allowlists.
- Validate device IDs against the linked user's authorized device set.
- Separate read-only tools from state-changing tools in policy and logs.
- Use least-privilege scopes and revocation for each connected service.
- Redact credentials and sensitive values from logs and error text.
- Apply bounded tool loops, payload sizes, and deadlines to prevent runaway requests.

## Failure handling

| Failure | Backend behavior | Spoken behavior |
|---|---|---|
| AI API timeout/unavailable | Stop this turn; retain session if possible; log redacted request ID | Briefly say the AI could not respond and invite retry |
| MCP server unavailable | Do not fabricate a result; mark tool unavailable | Say the connected service is unavailable and offer a retry |
| Tool schema/policy rejection | Do not dispatch; return safe failure to the model or ask clarification | Clarify or explain the requested action cannot be performed |
| Device absent/unavailable | Do not claim success; include observed failure | Say the device could not be reached |
| Ambiguous device | Do not dispatch | Ask which matching device the user means |
| Unsupported mode/range | Do not dispatch invalid setting | State supported choices or ask for a valid setting |
| Alexa session ended | Drop ephemeral context unless durable history was approved | Next invocation starts a new session |

## Deployment topology

```text
Alexa service
    │ TLS / Alexa request
    ▼
AWS Lambda skill endpoint (proposed)
    ├── AI provider API over TLS
    ├── Remote MCP servers over supported secure transport
    ├── Secret manager
    └── Optional short-lived/session store
          │
          └── Home Assistant or vendor API over a secure, authorized route
```

- A remote MCP endpoint must be reachable by the backend. A LAN-only home service needs a properly secured bridge or supported remote access; do not expose an unrestricted home network endpoint.
- Lambda is a starting proposal, not a fixed choice. The AI API and MCP servers must fit its runtime and request-duration constraints. A different HTTPS service may be selected if long-lived connections or provider limits require it.
- Keep the Alexa skill model/metadata and backend deployment configuration separate, with environment-specific endpoints and secrets.

## Observability

Record a correlation ID across Alexa request, AI request, MCP call, and home-platform action. Track timings, outcome category, server/tool identity, and retry count. Avoid logging full user utterances or complete tool payloads unless an explicit privacy decision permits it. Provide enough metadata to distinguish Alexa validation, AI API, MCP, authorization, and device failures.

## Requirement mapping

| Requirements | Architecture elements |
|---|---|
| FR-001–FR-004 | Alexa Custom Skill, endpoint request routing, session behavior |
| FR-005–FR-010 | AI provider adapter, MCP registry/client/router, policy module |
| FR-011–FR-015 | Home-control adapter and platform integration |
| FR-016–FR-021 | Secret storage, authorization, retention, logging, confirmation policy |
| NFR-001–NFR-005 | Bounded orchestration, provider limits, failure handling, observability, revocation |

## Open architecture decisions

1. Validate NVIDIA endpoint latency and free-tier availability against Alexa's request deadline.
2. Finalize and simulator-validate the `en-US` and `pt-BR` invocation names and free-form utterance model.
3. Home platform and AC model/API capabilities.
4. MCP server transport/auth requirements and whether servers are user-specific.
5. Deployment details for the private skill and backend.

## References

- [Alexa custom skill build steps](https://developer.amazon.com/en-US/docs/alexa/custom-skills/steps-to-build-a-custom-skill.html)
- [Alexa custom skill request and response JSON](https://developer.amazon.com/en-US/docs/alexa/custom-skills/request-and-response-json-reference.html)
- [Alexa+ MCP Toolkit overview](https://developer.amazon.com/docs/alexaplus/add-ons/mcp-toolkit-overview)
- [Alexa thermostat interface](https://developer.amazon.com/docs/alexaplus/device-apis/alexa-thermostatcontroller)
