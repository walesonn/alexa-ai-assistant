# Alexa AI Skill

Initial TypeScript backend for a standard Alexa Custom Skill. The Lambda entry
point is `src/index.ts`; Alexa request routing lives in `src/alexa/handler.ts`.

## Current scope

- Handles launch, conversation, help, stop/cancel, and session end requests.
- Keeps a short conversation context in Alexa session attributes.
- Routes AI turns through NVIDIA's OpenAI-compatible Chat Completions API in
  `src/ai/provider.ts`.
- Can discover tools from configured Streamable HTTP MCP servers,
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
explicit server IDs and HTTPS URLs. An enabled server exposes all tools it
advertises, so adding a server does not require copying its tool names into
configuration. Add an optional `tools` array only when you want to restrict
which tools from that server are available. Keep each server's bearer token in
a separate environment secret and reference its variable name with `tokenEnv`:

```json
[
  {
    "id": "calendar",
    "url": "https://mcp.example.com/mcp",
    "enabled": true,
    "tokenEnv": "CALENDAR_MCP_TOKEN"
  }
]
```

The model sees namespaced tools such as `calendar__search_events`. Only enabled
servers are exposed; a server's optional `tools` array restricts its discovered
tools. Discovery and calls use MCP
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

On Linux, background task status and results are stored in SQLite at
`data/alexa-jobs.sqlite` under the app directory. Set `JOB_DATABASE_PATH` in
`.env` to choose another location; relative paths are resolved from the app
working directory. The directory is created automatically and is ignored by
Git. Back up this file if you want to retain undelivered results across host
migration. Results are available for 24 hours. Conversation transcripts are not
stored. If PM2 restarts while a request is running, that pending task is marked
as failed and Alexa can report that on the user's next interaction.

This uses Node's built-in `node:sqlite` module, so use Node.js 22.5 or newer.

Set the Alexa HTTPS endpoint to `https://jarvis.example.com`. Check the server
locally with `curl http://127.0.0.1:3000/health`; it should return
`{"ok":true}`. Keep `.env` private and out of version control.

## Cloudflare Workers

The optional Worker entry point is `src/cloudflare.ts`; its Wrangler settings
are in `wrangler.jsonc`. It verifies Alexa's request signature and timestamp,
checks the skill ID, invokes the ASK SDK skill, and returns the Alexa JSON
response. Cloudflare populates the process environment from Worker bindings via
the compatibility flags in the Wrangler config.

Long requests use a Cloudflare D1 database named `alexa-jarvis-jobs`. The Worker
waits up to two seconds for a normal answer. If work is still running, Alexa
hears a short acknowledgement while the Worker continues it in the background.
The result is saved with the Alexa user ID, so the next interaction can retrieve
it even after the Alexa session ends or another Worker handles the request. A
completed result is available for 24 hours. If you ask another question before
it finishes, that new request is started too; the earlier result is spoken
first the next time Alexa retrieves a completed result. Model follow-up questions are kept in the active
Alexa session context, so answer them in that same session.

Create the D1 database once, then copy its ID into `wrangler.jsonc` in place of
`REPLACE_WITH_D1_DATABASE_ID`:

```sh
npx wrangler d1 create alexa-jarvis-jobs
```

Apply the schema locally and remotely:

```sh
npx wrangler d1 migrations apply alexa-jarvis-jobs --local
npx wrangler d1 migrations apply alexa-jarvis-jobs --remote
```

If the `JOBS` binding is not configured, the Worker falls back to synchronous
conversation handling. Lambda and the private Node server also remain
synchronous; background work is enabled for the Cloudflare deployment where
D1 provides shared durable results and `waitUntil` keeps the task alive.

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

## Logs

The app writes one structured JSON event per line to standard output/error.
Events include timestamps, severity, event names, durations, and request IDs
where available. Follow one Alexa turn by filtering for its `requestId`; use
`jobId` to follow background work. Provider events include model/request IDs,
token usage, status, and timing. MCP events include server/tool names and
discovery or call timing. Errors include the error name, code/status, message,
stack, and nested cause when available.

Logs deliberately omit utterances, user IDs, tool arguments/results, and
credentials. For PM2, use `pm2 logs alexa-jarvis-skill`; for Workers, use
`npx wrangler tail alexa-jarvis-skill`. Keep the log destination configured by
the process manager or platform so standard output and error are retained.

## Remaining work and external setup

The MCP registry, discovery, provider tool calling, allowlist, and bounded
dispatch are implemented. Home control still needs a selected platform (such
as Home Assistant), an authorized connection, and the actual AC's entity ID and
capabilities before a climate adapter can be implemented safely. Invocation
phrases still need simulator validation in both locales. Deployment is
configured for Lambda, a private Node server, or Cloudflare Workers; the
operator must supply the Alexa skill ID, provider key, endpoint, and any MCP
credentials.

Conversation history remains session-only. Background job records persist user
IDs and task results for up to 24 hours in D1; they do not persist full
transcripts. MCP credentials are read from environment variables rather than
stored in source-controlled files.
