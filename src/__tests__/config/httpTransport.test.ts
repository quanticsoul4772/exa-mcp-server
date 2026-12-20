import { describe, it, expect, jest } from '@jest/globals';

jest.unmock('../../config/index.js');

import { validateConfig } from '../../config/index.js';

const base = { exa: { apiKey: 'k' }, server: {}, logging: {}, environment: {}, tools: {}, cache: {} };

describe('HTTP transport configuration', () => {
  it('defaults to stdio on 127.0.0.1:8788', () => {
    expect(validateConfig(base).http).toEqual({
      transport: 'stdio', bind: { host: '127.0.0.1', port: 8788 }, allowedHosts: []
    });
  });

  it('stops on any transport other than stdio or http', () => {
    for (const transport of ['sse', 'HTTP', '']) {
      expect(() => validateConfig({ ...base, http: { transport } }))
        .toThrow('EXA_TRANSPORT must be stdio or http');
    }
  });

  it('stops on a bind that is not a loopback IP and port', () => {
    for (const bind of ['0.0.0.0:8788', '[::]:8788', 'localhost:8788', '127.0.0.1']) {
      expect(() => validateConfig({ ...base, http: { bind } })).toThrow('EXA_HTTP_BIND');
    }
  });

  it.each(['\n', '\r\n', ' '])('stops on a short token padded with %j', p => {
    const t = 'x'.repeat(31);
    for (const token of [p + t, t + p, p + t + p]) {
      expect(() => validateConfig({ ...base, http: { transport: 'http', token } }))
        .toThrow('at least 32 characters');
    }
  });

  it('requires a token for http and checks it under stdio', () => {
    expect(() => validateConfig({ ...base, http: { transport: 'http' } }))
      .toThrow('EXA_HTTP_TOKEN is required');
    expect(() => validateConfig({ ...base, http: { token: 'short' } }))
      .toThrow('at least 32 characters');
  });

  it('stops on a token no header can carry', () => {
    for (const bad of [' ', '\n', 'é']) {
      const token = 'x'.repeat(16) + bad + 'x'.repeat(16);
      expect(() => validateConfig({ ...base, http: { token } })).toThrow('"EXA_HTTP_TOKEN must be visible ASCII only; character 17 is not"');
    }
  });

  it('stops on an empty allowed-hosts entry', () => {
    for (const allowedHosts of ['', ',', 'a.example,,b.example', 'a.example, ', 'https://a.example', '*.a.example', 'a example', 'a.example:99999']) {
      expect(() => validateConfig({ ...base, http: { allowedHosts } }))
        .toThrow('EXA_HTTP_ALLOWED_HOSTS');
    }
  });

  it('accepts a valid http setup', () => {
    const token = 'x'.repeat(32);
    const http = { transport: 'http', bind: '[::1]:9000', token: ` ${token}\n`, allowedHosts: 'A.b, c.d:443' };
    expect(validateConfig({ ...base, http }).http).toEqual({
      ...http, bind: { host: '::1', port: 9000 }, token, allowedHosts: ['a.b', 'c.d']
    });
  });

  it('reads all four variables; an empty token is unset', () => {
    Object.assign(process.env, {
      EXA_TRANSPORT: 'stdio', EXA_HTTP_BIND: '127.0.0.1:1', EXA_HTTP_TOKEN: '', EXA_HTTP_ALLOWED_HOSTS: 'a.b'
    });
    expect(validateConfig().http).toEqual({
      transport: 'stdio', bind: { host: '127.0.0.1', port: 1 }, allowedHosts: ['a.b']
    });
  });

  it('reads the variables and hides the token', async () => {
    process.env.EXA_TRANSPORT = 'http';
    process.env.EXA_HTTP_TOKEN = 'x'.repeat(32);
    const { getSanitizedConfig } = await import('../../config/index.js');
    expect(getSanitizedConfig().http).toMatchObject({ transport: 'http', token: '[REDACTED]' });
  });
});