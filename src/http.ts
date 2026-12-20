import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildServer } from './server.js';
import { logError, structuredLogger } from './utils/pinoLogger.js';

type Options = { token: string; allowedHosts: string[] };

/** Whether the request carries the token; x-api-key is read only without a Bearer token */
function hasToken(req: IncomingMessage, token: string): boolean {
  const bearer = /^bearer (.*)$/i.exec(req.headers.authorization ?? '')?.[1];
  const given = Buffer.from(String(bearer ?? req.headers['x-api-key'] ?? ''));
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Loopback names may carry this server's port; allowed hosts may carry 443 */
function hostAllowed(req: IncomingMessage, allowedHosts: string[]): boolean {
  const host = req.headers.host?.toLowerCase();
  const own = String(req.socket.localAddress).replace(/.*:.*/, '[$&]'); // IPv6 in brackets
  return ['localhost', '127.0.0.1', '[::1]', own].some(h => host === h || host === `${h}:${req.socket.localPort}`)
    || allowedHosts.some(h => host === h || host === `${h}:443`);
}

/** Logs one line for a request; never a header value */
function logRequest({ method, headers }: IncomingMessage, path: string, status?: number): void {
  structuredLogger.info({
    method, path, status, hasAuthorization: 'authorization' in headers,
    hasApiKey: 'x-api-key' in headers, hasSessionId: 'mcp-session-id' in headers
  }, 'HTTP request');
}

/** Logs once: when the answer starts, or when the client leaves first */
function logOnce(req: IncomingMessage, res: ServerResponse, path: string): void {
  res.once('answer', status => logRequest(req, path, status));
  res.on('close', () => res.emit('answer'));
  const { writeHead } = res;
  res.writeHead = ((status: number, ...rest: []) => {
    res.emit('answer', status);
    return writeHead.call(res, status, ...rest);
  }) as typeof writeHead;
}

/** A fresh server for a new session */
async function openSession(sessions: Map<string, StreamableHTTPServerTransport>, tools: Set<string>) {
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: randomUUID,
    onsessioninitialized: id => { sessions.set(id, transport); }
  });
  transport.onclose = () => { sessions.delete(transport.sessionId ?? ''); };
  const { server } = buildServer(tools);
  server.server.onerror = () => logError('HTTP transport error'); // error texts can hold header values
  await server.connect(transport);
  return transport;
}

/** The status that refuses this request, if any */
function refusal(req: IncomingMessage, path: string, { token, allowedHosts }: Options): number | undefined {
  if (!hostAllowed(req, allowedHosts)) return 403;
  if (!/^\/mcp(\/|$)/.test(path)) return 404;
  return hasToken(req, token) ? undefined : 401;
}

/** The HTTP server; every session gets its own MCP server */
export function createHttpServer(options: Options, tools: Set<string>): Server {
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  return createServer(async (req, res) => {
    const path = (req.url ?? '').split('?')[0];
    logOnce(req, res, path);
    const status = refusal(req, path, options);
    if (status) return void res.writeHead(status).end();
    const id = String(req.headers['mcp-session-id'] ?? '');
    const session = id ? sessions.get(id) : await openSession(sessions, tools);
    if (!session) return void res.writeHead(404).end();
    await session.handleRequest(req, res);
  });
}