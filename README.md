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
invocation names are “Jarvis assistant” and “assistente Jarvis”.

Set `NVIDIA_API_KEY` in the deployment environment. `NVIDIA_MODEL` defaults to
`nvidia/nemotron-3.5-super-vl-120b-a12b`, and `NVIDIA_BASE_URL` defaults to
`https://integrate.api.nvidia.com/v1`; either can be overridden.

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

## Not implemented yet

The MCP registry/dispatch, home-control adapter, and deployment configuration
remain to be implemented. The skill is scoped for private use and keeps
conversation context within an Alexa session.
