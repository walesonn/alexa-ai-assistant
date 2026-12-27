import { RequestEnvelope } from "ask-sdk-model";
import {
  SkillRequestSignatureVerifier,
  TimestampVerifier,
} from "ask-sdk-express-adapter";
import { createSkill } from "./alexa/handler";
import { D1DatabaseBinding, D1JobStore } from "./conversation/jobs";
import { errorFields, logEvent } from "./observability/logger";

interface Env {
  ALEXA_SKILL_ID: string;
  JOBS?: D1DatabaseBinding;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

const signatureVerifier = new SkillRequestSignatureVerifier();
const timestampVerifier = new TimestampVerifier();

function getApplicationId(envelope: RequestEnvelope): string | undefined {
  const request = envelope as any;
  return (
    request.context?.System?.application?.applicationId ??
    request.session?.application?.applicationId
  );
}

export default {
  async fetch(request: Request, env: Env, executionContext: ExecutionContext): Promise<Response> {
    const startedAt = Date.now();
    const url = new URL(request.url);
    let requestId: string | undefined;
    logEvent("info", "http.request.received", {
      method: request.method,
      path: url.pathname,
    });
    const finish = (response: Response): Response => {
      logEvent(response.status >= 500 ? "error" : response.status >= 400 ? "warn" : "info", "http.request.completed", {
        requestId,
        method: request.method,
        path: url.pathname,
        status: response.status,
        durationMs: Date.now() - startedAt,
      });
      return response;
    };

    if (request.method === "GET" && url.pathname === "/health") {
      return finish(new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      }));
    }

    if (request.method !== "POST") {
      return finish(new Response("Method not allowed", { status: 405 }));
    }

    let body: string;
    try {
      body = await request.text();
    } catch (error) {
      logEvent("error", "http.request.body_read_failed", errorFields(error));
      return finish(new Response("Could not read request", { status: 400 }));
    }
    const headers = Object.fromEntries(request.headers.entries());

    try {
      const partial = JSON.parse(body) as { request?: { requestId?: unknown } };
      if (typeof partial.request?.requestId === "string") requestId = partial.request.requestId;
    } catch {
      logEvent("warn", "http.request.invalid_json", { bodyBytes: new TextEncoder().encode(body).byteLength });
      return finish(new Response("Invalid JSON", { status: 400 }));
    }

    try {
      await signatureVerifier.verify(body, headers);
      await timestampVerifier.verify(body);
    } catch (error) {
      logEvent("warn", "alexa.request.verification_failed", { requestId, ...errorFields(error) });
      return finish(new Response("Invalid Alexa request", { status: 400 }));
    }

    const envelope = JSON.parse(body) as RequestEnvelope;

    if (!env.ALEXA_SKILL_ID || getApplicationId(envelope) !== env.ALEXA_SKILL_ID) {
      logEvent("warn", "alexa.request.skill_id_rejected", {
        requestId,
        configured: Boolean(env.ALEXA_SKILL_ID),
        applicationIdPresent: Boolean(getApplicationId(envelope)),
      });
      return finish(new Response("Unexpected Alexa skill ID", { status: 400 }));
    }

    try {
      const jobs = env.JOBS ? new D1JobStore(env.JOBS) : undefined;
      const response = await createSkill(jobs, jobs ? executionContext : undefined).invoke(envelope);
      return finish(new Response(JSON.stringify(response), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      }));
    } catch (error) {
      logEvent("error", "alexa.skill.invocation_failed", { requestId, ...errorFields(error) });
      return finish(new Response("Skill request failed", { status: 500 }));
    }
  },
};
