import { afterEach, expect, it, vi } from 'vitest';
import analysis from './api/onlymonster/shift-analysis';
import proxy from './api/onlymonster/proxy';
import sync from './api/integrations/onlymonster/sync';
import testConnection from './api/integrations/onlymonster/test';
import inspector from './api/integrations/onlymonster/inspector';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['analysis report', analysis, 'GET', 'report'],
  ['paid AI advice', analysis, 'POST', 'ai'],
  ['experiment write', analysis, 'PATCH', 'experiments'],
  ['legacy proxy', proxy, 'GET', ''],
  ['legacy sync', sync, 'POST', ''],
  ['connection test', testConnection, 'POST', ''],
  ['inspector', inspector, 'GET', ''],
])('pauses %s without reading credentials or payloads and without network calls', async (_label, handler, method, action) => {
  const fetch = vi.fn(() => { throw new Error('Network calls forbidden'); });
  vi.stubGlobal('fetch', fetch);
  const req = {
    method, query: { action },
    get headers(): never { throw new Error('Credentials must not be read'); },
    get body(): never { throw new Error('Payload must not be read'); },
  };
  const res: any = {
    headers: {}, statusCode: 0, body: undefined,
    setHeader(key: string, value: string) { this.headers[key] = value; },
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
  };
  await handler(req, res);
  expect(res.statusCode).toBe(503);
  expect(res.body).toMatchObject({ success: false, paused: true, code: 'ONLYMONSTER_MANUAL_REPORTS_ONLY' });
  expect(res.headers['Cache-Control']).toBe('no-store');
  expect(fetch).not.toHaveBeenCalled();
});
