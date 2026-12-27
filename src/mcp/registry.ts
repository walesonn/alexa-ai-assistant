import Ajv from "ajv";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export interface McpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

interface ServerConfig {
  id: string;
  url: string;
  enabled: boolean;
  tokenEnv?: string;
  tools?: string[];
}

interface RegisteredTool {
  name: string;
  server: ServerConfig;
  remoteName: string;
  definition: McpTool;
}

const MAX_SERVERS = 8;
const MAX_TOOLS = 24;
const MAX_RESULT_CHARS = 8_000;
const REQUEST_TIMEOUT_MS = 1_500;
const ajv = new Ajv({ allErrors: true, strict: false });

function safeErrorDetails(error: unknown): Record<string, unknown> {
  if (!error || typeof error !== "object") return { errorName: "UnknownError" };
  const value = error as { name?: unknown; code?: unknown; status?: unknown; statusCode?: unknown; message?: unknown };
  let message = typeof value.message === "string" ? value.message : undefined;
  if (message) {
    for (const [name, secret] of Object.entries(process.env)) {
      if (/(?:KEY|TOKEN|SECRET)$/i.test(name) && secret) message = message.split(secret).join("[redacted]");
    }
  }
  const status = typeof value.status === "number" ? value.status : value.statusCode;
  return {
    errorName: typeof value.name === "string" ? value.name : "UnknownError",
    ...(typeof value.code === "string" ? { errorCode: value.code } : {}),
    ...(typeof status === "number" ? { status } : {}),
    ...(message ? { errorMessage: message.slice(0, 300) } : {}),
  };
}

function readServers(): ServerConfig[] {
  const raw = process.env.MCP_SERVERS_JSON;
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.length > MAX_SERVERS) {
    throw new Error(`MCP_SERVERS_JSON must be an array with at most ${MAX_SERVERS} servers`);
  }

  const ids = new Set<string>();
  return parsed.map((value, index) => {
    if (!value || typeof value !== "object") throw new Error(`Invalid MCP server at index ${index}`);
    const item = value as Record<string, unknown>;
    if (typeof item.id !== "string" || !/^[a-z0-9_-]{1,32}$/i.test(item.id) || ids.has(item.id)) {
      throw new Error(`MCP server ${index} must have a unique id using letters, numbers, _ or -`);
    }
    if (typeof item.url !== "string") throw new Error(`MCP server ${item.id} needs a URL`);
    const url = new URL(item.url);
    if (url.username || url.password) throw new Error(`MCP server ${item.id} must not embed credentials in its URL`);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) {
      throw new Error(`MCP server ${item.id} must use HTTPS (HTTP is allowed only for localhost)`);
    }
    if (item.tokenEnv !== undefined && typeof item.tokenEnv !== "string") {
      throw new Error(`MCP server ${item.id} tokenEnv must name an environment variable`);
    }
    if (item.tools !== undefined && (!Array.isArray(item.tools) || item.tools.some((tool) => typeof tool !== "string"))) {
      throw new Error(`MCP server ${item.id} tools must be an array of tool names`);
    }
    if (item.enabled === true && (!Array.isArray(item.tools) || item.tools.length === 0)) {
      throw new Error(`Enabled MCP server ${item.id} must have a non-empty tool allowlist`);
    }
    ids.add(item.id);
    return {
      id: item.id,
      url: url.toString(),
      enabled: item.enabled === true,
      tokenEnv: item.tokenEnv as string | undefined,
      tools: item.tools as string[] | undefined,
    };
  });
}

function createClient(server: ServerConfig): { client: Client; transport: StreamableHTTPClientTransport } {
  const headers: Record<string, string> = {};
  if (server.tokenEnv) {
    const token = process.env[server.tokenEnv];
    if (!token) throw new Error(`Credential for MCP server ${server.id} is not configured`);
    headers.authorization = `Bearer ${token}`;
  }
  const client = new Client({ name: "alexa-ai-skill", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: { headers, redirect: "error" },
    fetch: (input, init) => fetch(input, {
      ...init,
      signal: init?.signal
        ? AbortSignal.any([init.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
        : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  });
  return { client, transport };
}

export async function discoverTools(): Promise<RegisteredTool[]> {
  const servers = readServers().filter((server) => server.enabled);
  const discovered = await Promise.all(servers.map(async (server) => {
    let client: Client | undefined;
    const output: RegisteredTool[] = [];
    try {
      const connection = createClient(server);
      client = connection.client;
      const { transport } = connection;
      await client.connect(transport);
      const result = await client.listTools({}, { timeout: REQUEST_TIMEOUT_MS });
      for (const definition of result.tools) {
        if (!server.tools?.includes(definition.name)) continue;
        if (!definition.inputSchema || typeof definition.inputSchema !== "object") continue;
        const schemaText = JSON.stringify(definition.inputSchema);
        const description = definition.description?.slice(0, 2_000);
        if (schemaText.length > 12_000) continue;
        const exposedName = `${server.id}__${definition.name.replace(/[^a-zA-Z0-9_-]/g, "_")}`.slice(0, 64);
        if (output.some((tool) => tool.name === exposedName)) continue;
        output.push({
          name: exposedName,
          server,
          remoteName: definition.name,
          definition: {
            name: definition.name,
            description,
            inputSchema: definition.inputSchema as Record<string, unknown>,
          },
        });
      }
    } catch (error) {
      console.warn("MCP discovery failed", {
        serverId: server.id,
        ...safeErrorDetails(error),
      });
    } finally {
      await client?.close().catch(() => undefined);
    }
    return output;
  }));
  return discovered.flat().slice(0, MAX_TOOLS);
}

export async function callTool(
  tool: RegisteredTool,
  args: unknown,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<string> {
  const validate = ajv.compile(tool.definition.inputSchema);
  if (!validate(args)) throw new Error(`Invalid arguments for ${tool.name}`);

  const { client, transport } = createClient(tool.server);
  try {
    await client.connect(transport);
    const result = await client.callTool(
      { name: tool.remoteName, arguments: args as Record<string, unknown> },
      undefined,
      { timeout: Math.min(REQUEST_TIMEOUT_MS, timeoutMs) },
    );
    const pieces: string[] = [];
    let remaining = MAX_RESULT_CHARS;
    const content = Array.isArray(result.content) ? result.content : [];
    for (const item of content as Array<{ type: string; text?: string }>) {
      if (remaining <= 0) break;
      const value = item.type === "text" ? (item.text ?? "") : `[${item.type} content omitted]`;
      const piece = value.slice(0, remaining);
      pieces.push(piece);
      remaining -= piece.length;
    }
    return JSON.stringify({ isError: Boolean(result.isError), content: pieces.join("\n") });
  } finally {
    await client.close().catch(() => undefined);
  }
}
