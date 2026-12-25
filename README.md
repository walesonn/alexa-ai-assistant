# Alexa AI Skill

Initial TypeScript backend for a standard Alexa Custom Skill. The Lambda entry
point is `src/index.ts`; Alexa request routing lives in `src/alexa/handler.ts`.

## Current scope

- Handles launch, conversation, help, stop/cancel, and session end requests.
- Keeps a short conversation context in Alexa session attributes.
- Routes AI turns through NVIDIA's OpenAI-compatible Chat Completions API in
  `src/ai/provider.ts`.
- Can discover allowlisted tools from configured Streamable HTTP MCP servers,
  expose them to the AI model, validate arguments, and run a bounded tool loop.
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
invocation names are “Jarvis assistant” and “assistente Jarvis”.

Set `NVIDIA_API_KEY` in the deployment environment. `NVIDIA_MODEL` defaults to
`nvidia/nemotron-3.5-super-vl-120b-a12b`, and `NVIDIA_BASE_URL` defaults to
`https://integrate.api.nvidia.com/v1`; either can be overridden.

## MCP tools

MCP connections are disabled by default. Configure `MCP_SERVERS_JSON` with
explicit server IDs, HTTPS URLs, and tool allowlists. Keep each server's bearer
token in a separate environment secret and reference its variable name with
`tokenEnv`:

```json
[
  {
    "id": "calendar",
    "url": "https://mcp.example.com/mcp",
    "enabled": true,
    "tokenEnv": "CALENDAR_MCP_TOKEN",
    "tools": ["search_events", "create_event"]
  }
]
```

The model sees namespaced tools such as `calendar__search_events`. Only enabled
servers and allowlisted tools are exposed. Discovery and calls use MCP
Streamable HTTP, with per-request timeouts, schema validation, a 24-tool
discovery cap, and at most three calls per Alexa turn. Tool names involving
locks, doors, garages, or alarms are rejected because no confirmation flow is
configured. `MCP_SERVERS_JSON` is
configuration, not a secret; never put token values in it. For Cloudflare,
configure it as a Worker variable and add each token using `wrangler secret
put CALENDAR_MCP_TOKEN`.

## Run on your own server with PM2

The Node server entry point is `src/server.ts`. It verifies Alexa signatures,
timestamps, and the configured skill ID before invoking the same ASK SDK skill.
It listens on `127.0.0.1:3000` by default and exposes `GET /health` for checks.

Install PM2, build the app, and create a local environment file:

```sh
npm install
npm install --global pm2
cp .env.example .env
```

Fill `.env` with `NVIDIA_API_KEY` and the exact `ALEXA_SKILL_ID`. Then start it:

```sh
npm run build
npm run pm2:start
pm2 save
pm2 logs alexa-jarvis-skill
```

The server listens only on loopback. Put Caddy or Nginx in front of it to
provide a public HTTPS endpoint for Alexa. For example, with Caddy:

```caddyfile
jarvis.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Set the Alexa HTTPS endpoint to `https://jarvis.example.com`. Check the server
locally with `curl http://127.0.0.1:3000/health`; it should return
`{"ok":true}`. Keep `.env` private and out of version control.

## Cloudflare Workers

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

Check Worker reachability with `curl https://<worker-url>/health`; it should
return `{"ok":true}`. Use `npx wrangler tail alexa-jarvis-skill` while testing
the skill to see whether Alexa requests reach the Worker.

## Remaining work and external setup

The MCP registry, discovery, provider tool calling, allowlist, and bounded
dispatch are implemented. Home control still needs a selected platform (such
as Home Assistant), an authorized connection, and the actual AC's entity ID and
capabilities before a climate adapter can be implemented safely. Invocation
phrases still need simulator validation in both locales. Deployment is
configured for Lambda, a private Node server, or Cloudflare Workers; the
operator must supply the Alexa skill ID, provider key, endpoint, and any MCP
credentials.

Conversation history remains session-only. The backend does not persist
transcripts, and MCP credentials are read from environment variables rather
than stored in source-controlled files.
