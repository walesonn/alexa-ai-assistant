import Ajv from "ajv";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { errorFields, logEvent } from "../observability/logger";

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
const MAX_TOOLS = 24000;
const MAX_RESULT_CHARS = 8_000;
const REQUEST_TIMEOUT_MS = 1_500;
const ajv = new Ajv({ allErrors: true, strict: false });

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

export async function discoverTools(requestId?: string): Promise<RegisteredTool[]> {
  let servers: ServerConfig[];
  try {
    servers = readServers().filter((server) => server.enabled);
  } catch (error) {
    logEvent("error", "mcp.configuration.invalid", { requestId, ...errorFields(error) });
    throw error;
  }
  logEvent("info", "mcp.discovery.started", { requestId, enabledServerCount: servers.length });
  const discovered = await Promise.all(servers.map(async (server) => {
    let client: Client | undefined;
    const output: RegisteredTool[] = [];
    const startedAt = Date.now();
    logEvent("info", "mcp.server.discovery.started", { requestId, serverId: server.id });
    try {
      const connection = createClient(server);
      client = connection.client;
      const { transport } = connection;
      await client.connect(transport);
      const result = await client.listTools({}, { timeout: REQUEST_TIMEOUT_MS });
      for (const definition of result.tools) {
        if (server.tools && !server.tools.includes(definition.name)) continue;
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
      logEvent("info", "mcp.server.discovery.completed", {
        requestId,
        serverId: server.id,
        advertisedToolCount: result.tools.length,
        exposedToolCount: output.length,
        durationMs: Date.now() - startedAt,
      });
    } catch (error) {
      logEvent("error", "mcp.server.discovery.failed", {
        serverId: server.id,
        requestId,
        durationMs: Date.now() - startedAt,
        ...errorFields(error),
      });
    } finally {
      await client?.close().catch(() => undefined);
    }
    return output;
  }));
  const tools = discovered.flat().slice(0, MAX_TOOLS);
  logEvent("info", "mcp.discovery.completed", {
    requestId,
    enabledServerCount: servers.length,
    discoveredToolCount: discovered.flat().length,
    exposedToolCount: tools.length,
    toolLimitReached: discovered.flat().length > MAX_TOOLS,
  });
  return tools;
}

export async function callTool(
  tool: RegisteredTool,
  args: unknown,
  timeoutMs = REQUEST_TIMEOUT_MS,
  requestId?: string,
): Promise<string> {
  const validate = ajv.compile(tool.definition.inputSchema);
  if (!validate(args)) throw new Error(`Invalid arguments for ${tool.name}`);

  const { client, transport } = createClient(tool.server);
  const startedAt = Date.now();
  logEvent("info", "mcp.tool.call.started", {
    requestId,
    serverId: tool.server.id,
    toolName: tool.name,
    timeoutMs: Math.min(REQUEST_TIMEOUT_MS, timeoutMs),
  });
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
    if (result.isError) {
      logEvent("warn", "mcp.tool.call.returned_error", {
        requestId,
        serverId: tool.server.id,
        toolName: tool.name,
        durationMs: Date.now() - startedAt,
      });
    } else {
      logEvent("info", "mcp.tool.call.completed", {
        requestId,
        serverId: tool.server.id,
        toolName: tool.name,
        durationMs: Date.now() - startedAt,
        contentPieceCount: pieces.length,
        resultChars: MAX_RESULT_CHARS - remaining,
      });
    }
    return JSON.stringify({ isError: Boolean(result.isError), content: pieces.join("\n") });
  } catch (error) {
    logEvent("error", "mcp.tool.call.failed", {
      requestId,
      serverId: tool.server.id,
      toolName: tool.name,
      durationMs: Date.now() - startedAt,
      ...errorFields(error),
    });
    throw error;
  } finally {
    await client.close().catch(() => undefined);
  }
}
