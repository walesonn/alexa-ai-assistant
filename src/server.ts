import "dotenv/config";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { RequestEnvelope } from "ask-sdk-model";
import {
  SkillRequestSignatureVerifier,
  TimestampVerifier,
} from "ask-sdk-express-adapter";
import { createSkill } from "./alexa/handler";
import { SqliteJobStore } from "./conversation/jobs";
import { errorFields, logEvent } from "./observability/logger";

const signatureVerifier = new SkillRequestSignatureVerifier();
const timestampVerifier = new TimestampVerifier();
const port = Number(process.env.PORT ?? 3000);
const maxBodyBytes = 1024 * 1024;
const jobs = new SqliteJobStore(process.env.JOB_DATABASE_PATH ?? "data/alexa-jobs.sqlite");
const skillInstance = createSkill(jobs, {
  waitUntil(promise) {
    void promise.catch((error) => {
      logEvent("error", "jobs.background_persistence.failed", errorFields(error));
    });
  },
});

function send(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
  });
  response.end(body);
}

function getApplicationId(envelope: RequestEnvelope): string | undefined {
  const request = envelope as any;
  return (
    request.context?.System?.application?.applicationId ??
    request.session?.application?.applicationId
  );
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBodyBytes) throw new Error("Request body too large");
    chunks.push(buffer);
  }

  return Buffer.concat(chunks).toString("utf8");
}

const server = createServer(async (request, response) => {
  const startedAt = Date.now();
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  let requestId: string | undefined;
  logEvent("info", "http.request.received", {
    method: request.method,
    path: url.pathname,
  });
  response.once("finish", () => logEvent("info", "http.request.completed", {
    requestId,
    method: request.method,
    path: url.pathname,
    status: response.statusCode,
    durationMs: Date.now() - startedAt,
  }));

  if (request.method === "GET" && url.pathname === "/health") {
    send(response, 200, JSON.stringify({ ok: true }));
    return;
  }

  if (request.method !== "POST" || url.pathname !== "/") {
    send(response, 404, JSON.stringify({ error: "Not found" }));
    return;
  }

  let body: string;
  try {
    body = await readBody(request);
  } catch (error) {
    const tooLarge = error instanceof Error && error.message === "Request body too large";
    logEvent("warn", "http.request.body_read_failed", {
      bodyLimitBytes: maxBodyBytes,
      ...errorFields(error),
    });
    send(response, tooLarge ? 413 : 400, JSON.stringify({ error: tooLarge ? "Request too large" : "Could not read request" }));
    return;
  }

  let envelope: RequestEnvelope;
  try {
    envelope = JSON.parse(body) as RequestEnvelope;
    requestId = envelope.request?.requestId;
  } catch (error) {
    logEvent("warn", "http.request.invalid_json", { bodyBytes: Buffer.byteLength(body), ...errorFields(error) });
    send(response, 400, JSON.stringify({ error: "Invalid JSON" }));
    return;
  }

  try {
    await signatureVerifier.verify(body, request.headers);
    await timestampVerifier.verify(body);
  } catch (error) {
    logEvent("warn", "alexa.request.verification_failed", { requestId, ...errorFields(error) });
    send(response, 400, JSON.stringify({ error: "Invalid Alexa request" }));
    return;
  }

  if (!process.env.ALEXA_SKILL_ID || getApplicationId(envelope) !== process.env.ALEXA_SKILL_ID) {
    logEvent("warn", "alexa.request.skill_id_rejected", {
      requestId,
      configured: Boolean(process.env.ALEXA_SKILL_ID),
      applicationIdPresent: Boolean(getApplicationId(envelope)),
    });
    send(response, 400, JSON.stringify({ error: "Unexpected Alexa skill ID" }));
    return;
  }

  try {
    const skillResponse = await skillInstance.invoke(envelope);
    send(response, 200, JSON.stringify(skillResponse));
  } catch (error) {
    logEvent("error", "alexa.skill.invocation_failed", { requestId, ...errorFields(error) });
    send(response, 500, JSON.stringify({ error: "Skill request failed" }));
  }
});

server.listen(port, "127.0.0.1", () => {
  logEvent("info", "server.started", {
    host: "127.0.0.1",
    port,
    nodeVersion: process.version,
    nvidiaApiKeyConfigured: Boolean(process.env.NVIDIA_API_KEY),
    alexaSkillIdConfigured: Boolean(process.env.ALEXA_SKILL_ID),
    mcpServerConfigPresent: Boolean(process.env.MCP_SERVERS_JSON),
    jobDatabaseConfigured: Boolean(process.env.JOB_DATABASE_PATH),
  });
});

server.on("error", (error) => {
  logEvent("error", "server.start_failed", errorFields(error));
  process.exitCode = 1;
});
