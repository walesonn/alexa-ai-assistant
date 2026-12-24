# Architecture decisions — Alexa AI voice, MCP, and home control

| ID | Decision | Status | Rationale / consequence |
|---|---|---|---|
| ADR-001 | Use a standard Alexa Custom Skill as the voice entry point. | Proposed | Matches the requested invocation name, greeting, and skill-session conversation. Alexa+ MCP add-ons are a separate integration model. |
| ADR-002 | Place MCP client and tool orchestration in the skill backend. | Proposed | The user's AI API remains the reasoning model, while the backend can connect multiple MCP servers and execute its requested tools. |
| ADR-003 | Use NVIDIA's OpenAI-compatible Chat Completions API behind the conversation provider interface. | Accepted | NVIDIA is selected; the model defaults to `nvidia/nemotron-3.5-super-vl-120b-a12b`, and the base URL and key are configurable. |
| ADR-004 | Use an explicit MCP server/tool registry and allowlist. | Proposed | Prevents arbitrary model-directed connections and supports per-server authentication, permissions, and revocation. |
| ADR-005 | Put home control behind a platform-neutral adapter. | Proposed | Home Assistant, vendor APIs, or another hub can be selected after the user's current setup is known. |
| ADR-006 | Keep context session-scoped. | Accepted | The first release is private and will not retain conversation history across Alexa sessions. |
| ADR-007 | Start with TypeScript on AWS Lambda. | Tentative | Fits a request-driven custom skill backend; confirm repository runtime, API latency, MCP connection behavior, and Alexa request limits before implementation. |
| ADR-008 | Do not assume Alexa-app devices are directly controllable from the custom skill. | Accepted constraint | Home actions require an authorized underlying hub, vendor API, or another supported control integration. |

## Pending decisions

- Validate NVIDIA endpoint latency and free-tier availability against Alexa's request deadline.
- Validate invocation names and utterance capture in the Alexa simulator for `en-US` and `pt-BR`.
- Identify the AC and current home-control platform.
- Select initial MCP servers and their authentication flows.
- Private-only distribution selected for the initial release.
- Session-only conversation context selected for the initial release.
