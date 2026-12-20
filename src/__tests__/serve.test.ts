import { it, expect, jest } from '@jest/globals';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { serve } from '../serve.js';
import { logInfo } from '../utils/pinoLogger.js';

it('logs the port it listens on', async () => {
  const server = await serve(new Set(), { ...http, transport: 'http', token: 'x'.repeat(32) });
  const { port } = server!.address() as { port: number };
  server!.close();
  expect(jest.mocked(logInfo).mock.calls.flat().join()).toContain(`127.0.0.1 port ${port}:`);
});

const http = { transport: 'stdio' as const, bind: { host: '127.0.0.1', port: 0 }, allowedHosts: [] };

it('serves over stdio', async () => {
  const start = jest.spyOn(StdioServerTransport.prototype, 'start').mockResolvedValue();
  expect(await serve(new Set(), http)).toBeUndefined();
  expect(start).toHaveBeenCalledTimes(1);
});