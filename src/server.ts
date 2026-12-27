import "dotenv/config";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { RequestEnvelope } from "ask-sdk-model";
import {
  SkillRequestSignatureVerifier,
  TimestampVerifier,
} from "ask-sdk-express-adapter";
import { createSkill } from "./alexa/handler";
import { SqliteJobStore } from "./conversation/jobs";

const signatureVerifier = new SkillRequestSignatureVerifier();
const timestampVerifier = new TimestampVerifier();
const port = Number(process.env.PORT ?? 3000);
const maxBodyBytes = 1024 * 1024;
const jobs = new SqliteJobStore(process.env.JOB_DATABASE_PATH ?? "data/alexa-jobs.sqlite");
const skillInstance = createSkill(jobs, {
  waitUntil(promise) {
    void promise.catch((error) => {
      console.error("Background task persistence failed", {
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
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
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  console.log("Node server request received", {
    method: request.method,
    path: url.pathname,
  });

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
    send(response, tooLarge ? 413 : 400, JSON.stringify({ error: tooLarge ? "Request too large" : "Could not read request" }));
    return;
  }

  try {
    await signatureVerifier.verify(body, request.headers);
    await timestampVerifier.verify(body);
  } catch (error) {
    console.warn("Alexa request verification failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    send(response, 400, JSON.stringify({ error: "Invalid Alexa request" }));
    return;
  }

  let envelope: RequestEnvelope;
  try {
    envelope = JSON.parse(body) as RequestEnvelope;
  } catch {
    send(response, 400, JSON.stringify({ error: "Invalid JSON" }));
    return;
  }

  if (!process.env.ALEXA_SKILL_ID || getApplicationId(envelope) !== process.env.ALEXA_SKILL_ID) {
    console.warn("Alexa skill ID check failed", {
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
    console.error("Alexa skill invocation failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    send(response, 500, JSON.stringify({ error: "Skill request failed" }));
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Alexa skill server listening on 127.0.0.1:${port}`);
});

server.on("error", (error) => {
  console.error("Alexa skill server failed to start", { errorName: error.name });
  process.exitCode = 1;
});
