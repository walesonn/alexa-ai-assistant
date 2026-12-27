type LogLevel = "info" | "warn" | "error";
type LogFields = Record<string, unknown>;

function redact(value: string): string {
  let output = value;
  for (const [name, secret] of Object.entries(process.env)) {
    if (/(?:KEY|TOKEN|SECRET|PASSWORD)$/i.test(name) && secret) {
      output = output.split(secret).join("[redacted]");
    }
  }
  return output.slice(0, 2_000);
}

export function errorFields(error: unknown): LogFields {
  if (!error || typeof error !== "object") {
    return { errorName: "UnknownError", errorMessage: String(error).slice(0, 300) };
  }
  const value = error as {
    name?: unknown;
    code?: unknown;
    status?: unknown;
    statusCode?: unknown;
    requestID?: unknown;
    requestId?: unknown;
    message?: unknown;
    stack?: unknown;
    cause?: unknown;
  };
  const status = typeof value.status === "number" ? value.status : value.statusCode;
  const message = typeof value.message === "string" ? redact(value.message) : undefined;
  const stack = typeof value.stack === "string" ? redact(value.stack) : undefined;
  const cause = value.cause && value.cause !== error ? errorFields(value.cause) : undefined;
  return {
    errorName: typeof value.name === "string" ? value.name : "UnknownError",
    ...(typeof value.code === "string" ? { errorCode: value.code } : {}),
    ...(typeof status === "number" ? { errorStatus: status } : {}),
    ...(typeof value.requestID === "string" ? { providerRequestId: value.requestID } : {}),
    ...(typeof value.requestId === "string" ? { providerRequestId: value.requestId } : {}),
    ...(message ? { errorMessage: message.slice(0, 500) } : {}),
    ...(stack ? { errorStack: stack } : {}),
    ...(cause ? { cause } : {}),
  };
}

export function logEvent(level: LogLevel, event: string, fields: LogFields = {}): void {
  const record = {
    timestamp: new Date().toISOString(),
    level,
    event,
    service: "alexa-ai-skill",
    ...(process.env.NODE_ENV ? { environment: process.env.NODE_ENV } : {}),
    ...fields,
  };
  const line = JSON.stringify(record);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}
