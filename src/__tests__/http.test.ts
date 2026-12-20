import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { request, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { createHttpServer } from '../http.js';
import { serve } from '../serve.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { logError, structuredLogger } from '../utils/pinoLogger.js';

/** A client transport to the test server, sending these headers */
const transportWith = (headers: Record<string, string>) => new StreamableHTTPClientTransport(
  new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`), { sessionId: headers['mcp-session-id'], requestInit: { headers },
    reconnectionOptions: {
      maxRetries: 0, initialReconnectionDelay: 0, maxReconnectionDelay: 0, reconnectionDelayGrowFactor: 1
    } }
);

/** An SDK client connected with the right token */
async function open() {
  const transport = transportWith({ 'x-api-key': token });
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(transport);
  return { client, transport };
}

const token = 't'.repeat(32);
let server: Server;

beforeEach(done => {
  server = createHttpServer({ token, allowedHosts: ['exa.example'] }, new Set());
  server.listen(0, '127.0.0.1', done);
});
afterEach(() => { server.closeAllConnections(); server.close(); });

type Reply = { status?: number; headers: Record<string, unknown>; body: string };
const send = (headers = {}, path = '/mcp', method = 'POST', data = '{}') => new Promise<Reply>((resolve, reject) => {
  const { port } = server.address() as AddressInfo;
  request({ host: '127.0.0.1', port, path, method, headers }, res => {
    let body = '';
    res.on('data', chunk => { body += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on('error', reject).end(data);
});

/** A request whose body never arrives */
const unfinished = () => request({
  host: '127.0.0.1', port: (server.address() as AddressInfo).port, path: '/mcp', method: 'POST',
  headers: {
    'x-api-key': token, 'content-length': 9, 'content-type': 'application/json',
    accept: 'application/json, text/event-stream'
  }
}).on('error', () => undefined);

describe('HTTP access', () => {
  it('answers 401 to a missing or wrong token', async () => {
    for (const headers of [{}, { 'x-api-key': `${token}t` }, { 'x-api-key': 'w'.repeat(32) }]) {
      expect(await send(headers)).toMatchObject({ status: 401, body: '' });
    }
  });

  it('checks a Bearer token, not the x-api-key beside it', async () => {
    const reply = await send({ authorization: `bearer ${'w'.repeat(32)}`, 'x-api-key': token });
    expect(reply.status).toBe(401);
    expect(reply.headers).not.toHaveProperty('www-authenticate');
  });

  it('answers 404 without a token off /mcp, and 401 under it', async () => {
    for (const path of ['/', '/mcpx', '/.well-known/oauth-protected-resource/mcp']) {
      expect((await send({}, path)).status).toBe(404);
    }
    expect((await send({}, '/mcp/x')).status).toBe(401);
  });

  it.each([
    ['evil.example', true], ['127.0.0.2', true], ['localhost:443', true], ['exa.example:1', true],
    ['localhost', false], ['[::1]', false], ['EXA.example:443', false], ['exa.example', false]
  ])('Host %s gets 403: %s', async (host, refused) => {
    const { status } = await send({ host, 'x-api-key': token });
    expect(status).toBe(refused ? 403 : 406);
  });

  it('accepts either token header, and answers 404 to an unknown session', async () => {
    for (const auth of [{ 'x-api-key': token }, { authorization: `Bearer ${token}` }]) {
      expect((await send({ ...auth, 'mcp-session-id': 'none' })).status).toBe(404);
    }
  });

  it('ends only the session a client closes', async () => {
    const [a, b] = [await open(), await open()];
    const closed = { 'x-api-key': token, 'mcp-session-id': a.transport.sessionId };
    await a.transport.terminateSession();
    expect((await send(closed)).status).toBe(404);
    expect((await b.client.listTools()).tools).toHaveLength(5);
  });

  it('keeps a session whose client disconnects without closing it', async () => {
    const { client, transport } = await open();
    const id = transport.sessionId;
    await client.close();
    const next = new Client({ name: 'next', version: '0' });
    await next.connect(transportWith({ 'x-api-key': token, 'mcp-session-id': String(id) }));
    expect((await next.listTools()).tools).toHaveLength(5);
  });

  it('serves the selected tools on the configured address', async () => {
    server.close();
    const bind = { host: '127.0.0.1', port: 0 };
    server = (await serve(new Set(['web_fetch']), { transport: 'http', bind, token, allowedHosts: ['a.b'] }))!;
    expect((await send({ host: 'a.b', 'x-api-key': token })).status).toBe(406);
    const { tools } = await (await open()).client.listTools();
    expect(tools.map(t => t.name)).toEqual(['web_fetch']);
    expect(server.address()).toMatchObject({ address: '127.0.0.1' });
  });

  it('forgets a closed session', async () => {
    const { transport } = await open();
    const closed = { 'x-api-key': token, 'mcp-session-id': transport.sessionId };
    await transport.terminateSession();
    expect(await send(closed)).toMatchObject({ status: 404, body: '' });
  });

  it('accepts its own address as Host', async () => {
    server.close();
    server = createHttpServer({ token, allowedHosts: [] }, new Set());
    await new Promise<void>(done => server.listen(0, '127.0.0.2', done));
    const { port } = server.address() as AddressInfo;
    const reply = await fetch(`http://127.0.0.2:${port}/mcp`, { headers: { 'x-api-key': token } });
    expect(reply.status).toBe(406);
  });

  it('logs a fixed line for an SDK error, not its header value', async () => {
    const { transport } = await open();
    const id = { 'x-api-key': token, 'mcp-session-id': transport.sessionId };
    await send({ ...id, 'mcp-protocol-version': 'secret' }, '/mcp', 'DELETE');
    expect(jest.mocked(logError).mock.calls).toEqual([['HTTP transport error']]);
  });

  it('checks the Host first', async () => {
    for (const path of ['/mcp', '/']) {
      expect((await send({ host: 'evil.example' }, path)).status).toBe(403);
    }
  });

  it('logs a client that leaves before the answer', async () => {
    const req = unfinished();
    server.once('request', () => req.destroy());
    req.flushHeaders();
    const { calls } = jest.mocked(structuredLogger.info).mock;
    while (!calls.length) await new Promise(done => setTimeout(done, 20));
    expect(calls.map(([line]) => line)).toEqual([expect.objectContaining({ status: undefined })]);
  });

  it('logs one line per request, without header values', async () => {
    await send({ authorization: 'Bearer x', 'mcp-session-id': 'y' }, '/mcp?q=1');
    expect(jest.mocked(structuredLogger.info).mock.calls).toEqual([[{
      method: 'POST', path: '/mcp', status: 401, hasAuthorization: true, hasApiKey: false, hasSessionId: true
    }, 'HTTP request']]);
  });
});