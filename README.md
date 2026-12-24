# Alexa AI Skill

Initial TypeScript backend for a standard Alexa Custom Skill. The Lambda entry
point is `src/index.ts`; Alexa request routing lives in `src/alexa/handler.ts`.

## Current scope

- Handles launch, conversation, help, stop/cancel, and session end requests.
- Keeps a short conversation context in Alexa session attributes.
- Routes AI turns through NVIDIA's OpenAI-compatible Chat Completions API in
  `src/ai/provider.ts`.
- Uses `NVIDIA_MODEL` to select the model; the default is
  `nvidia/nemotron-3.5-super-vl-120b-a12b`.

## Local setup

```sh
npm install
npm run build
```

The build output is written to `dist/`. Configure an Alexa Custom Skill to use
the compiled Lambda handler exported from `dist/index.js`. Interaction models
for `en-US` and `pt-BR` are in `skill-package/interactionModels/custom/`. Their
invocation names are “Jarvis assistant” and “assistente Jarvis”. The phrase you
gave is a launch phrase; Alexa requires a separate invocation name.

Set `NVIDIA_API_KEY` in the deployment environment. `NVIDIA_MODEL` defaults to
`nvidia/nemotron-3.5-super-vl-120b-a12b`, and `NVIDIA_BASE_URL` defaults to
`https://integrate.api.nvidia.com/v1`; either can be overridden.

## Cloudflare Workers example

The optional Worker entry point is `src/cloudflare.ts`; its Wrangler settings
are in `wrangler.jsonc`. It verifies Alexa's request signature and timestamp,
checks the skill ID, invokes the same ASK SDK skill, and returns the Alexa JSON
response. Cloudflare populates the process environment from Worker bindings via
the compatibility flags in the Wrangler config.

For local development, copy `.dev.vars.example` to `.dev.vars`, then fill in
your NVIDIA API key and Alexa skill ID. Do not commit `.dev.vars`.

For deployment, add the two values as Cloudflare secrets and deploy:

```sh
npx wrangler secret put NVIDIA_API_KEY
npx wrangler secret put ALEXA_SKILL_ID
npm run cf:deploy
```

Wrangler prints the HTTPS Worker URL after deployment. In the Alexa Developer
Console, open **Build → Endpoint**, choose **HTTPS**, and paste that URL. For
private development, the `workers.dev` URL is a simple starting point. A
published skill needs an endpoint domain and certificate that meet Alexa's
security and certification rules.

## Not implemented yet

The MCP registry/dispatch, home-control adapter, and deployment configuration
remain to be implemented. The skill is scoped for private use and keeps
conversation context within an Alexa session.
