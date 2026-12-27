import { RequestEnvelope } from "ask-sdk-model";
import {
  SkillRequestSignatureVerifier,
  TimestampVerifier,
} from "ask-sdk-express-adapter";
import { createSkill } from "./alexa/handler";
import { D1DatabaseBinding, D1JobStore } from "./conversation/jobs";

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
    const url = new URL(request.url);
    console.log("Worker request received", {
      method: request.method,
      path: url.pathname,
    });

    if (request.method === "GET" && url.pathname === "/health") {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405 });
    }

    const body = await request.text();
    const headers = Object.fromEntries(request.headers.entries());

    try {
      await signatureVerifier.verify(body, headers);
      await timestampVerifier.verify(body);
    } catch (error) {
      console.warn("Alexa request verification failed", {
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      return new Response("Invalid Alexa request", { status: 400 });
    }

    let envelope: RequestEnvelope;
    try {
      envelope = JSON.parse(body) as RequestEnvelope;
    } catch (error) {
      console.warn("Alexa request JSON parsing failed", {
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      return new Response("Invalid JSON", { status: 400 });
    }

    if (!env.ALEXA_SKILL_ID || getApplicationId(envelope) !== env.ALEXA_SKILL_ID) {
      console.warn("Alexa skill ID check failed", {
        configured: Boolean(env.ALEXA_SKILL_ID),
        applicationIdPresent: Boolean(getApplicationId(envelope)),
      });
      return new Response("Unexpected Alexa skill ID", { status: 400 });
    }

    try {
      const jobs = env.JOBS ? new D1JobStore(env.JOBS) : undefined;
      const response = await createSkill(jobs, jobs ? executionContext : undefined).invoke(envelope);
      return new Response(JSON.stringify(response), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    } catch (error) {
      console.error("Alexa skill invocation failed", {
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      return new Response("Skill request failed", { status: 500 });
    }
  },
};
