import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { once } from 'node:events';
import { Config } from './config/index.js';
import { createHttpServer } from './http.js';
import { buildServer } from './server.js';
import { logError, logInfo } from './utils/pinoLogger.js';

/** Build the server and serve it over stdio */
async function serveStdio(specifiedTools: Set<string>): Promise<void> {
  const { server, registered } = buildServer(specifiedTools);
  logInfo(`Starting Exa MCP server with ${registered.length} tools: ${registered.join(', ')}`);

  const transport = new StdioServerTransport();
  transport.onerror = (error) => {
    logError(`Transport error: ${error.message}`);
  };
  await server.connect(transport);
  logInfo("Exa Search MCP server running on stdio");
}

/** Resolves once the server is listening */
async function serveHttp(tools: Set<string>, { bind, token, allowedHosts }: Config['http']) {
  if (!token) throw new Error('EXA_HTTP_TOKEN is required when EXA_TRANSPORT is http');
  const server = createHttpServer({ token, allowedHosts }, tools).listen(bind.port, bind.host);
  await once(server, 'listening');
  return server;
}

export async function serve(tools: Set<string>, http: Config['http']) {
  if (http.transport === 'stdio') return void await serveStdio(tools);
  const server = await serveHttp(tools, http);
  const names = buildServer(tools).registered.join(', ');
  const { port } = server.address() as { port: number };
  logInfo(`Exa MCP server on ${http.bind.host} port ${port}: ${names}`);
  return server;
}