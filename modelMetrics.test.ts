import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { modelWindows, summarizeModelTransactions } from './api/_lib/model-metrics';
import handler from './api/onlymonster/analytics';

const mock = vi.hoisted(() => ({token: vi.fn(), session: vi.fn()}));
vi.mock('./api/_lib/om-store', () => ({getOmToken: mock.token, isPlaceholderToken: (value: string) => !value}));
vi.mock('./api/_lib/auth', () => ({requireSession: mock.session}));

const response = () => ({setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn()});
const tx = (id: string, value: number | null, type = 'Payment for message', status = 'done', timestamp = '2026-12-01T22:00:00Z') => ({id, amount: value, type, status, timestamp});
const {current, previous} = modelWindows('2026-12-03', 7);

describe('model metrics', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T13:00:00Z'));
    mock.token.mockResolvedValue('synthetic-test-key');
    mock.session.mockResolvedValue({role: 'owner'});
  });
  afterEach(() => {vi.clearAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});

  it('uses completed Kyiv days with no overlap, including a purchase exactly at midnight', () => {
    expect(current).toEqual({startDate: '2026-11-26', endDate: '2026-12-02', start: '2026-11-25T22:00:00.000Z', end: '2026-12-02T22:00:00.000Z'});
    expect(previous.end).toBe(current.start);
    const data = summarizeModelTransactions([
      tx('1', 9.99, undefined, undefined, '2026-11-25T21:59:59Z'),
      tx('2', 10, undefined, undefined, current.start),
      tx('3', 39.99), tx('3', 39.99), tx('4', 40), tx('5', 100, 'Tip from'),
      tx('6', 70, undefined, 'pending_return'), tx('7', null),
      tx('8', 100, undefined, undefined, current.end),
    ], current, previous);
    expect(data.currentPrices).toEqual([{count: 0, gross: 0}, {count: 1, gross: 10}, {count: 1, gross: 39.99}, {count: 1, gross: 40}, {count: 0, gross: 0}]);
    expect(data.previousPrices[0]).toEqual({count: 1, gross: 9.99});
    expect(data.exactPrices).toContainEqual({price: 39.99, count: 1, previous: 0, gross: 39.99});
    expect(data.days.at(-1)).toEqual({date: '2026-12-02', gross: 179.99, ppvGross: 79.99});
    expect(data.pendingReturns).toBe(1);
    expect(data.unknownAmounts).toBe(1);
  });

  it('checks Owner access and methods before requesting any provider data', async () => {
    const res = response();
    mock.session.mockResolvedValueOnce({role: 'admin'});
    await handler({method: 'GET', query: {resource: 'model-metrics', days: '7'}}, res);
    expect(res.status).toHaveBeenLastCalledWith(403);
    await handler({method: 'POST', query: {resource: 'model-prices', days: '7', account: '1'}}, res);
    expect(res.status).toHaveBeenLastCalledWith(405);
    expect(mock.token).not.toHaveBeenCalled();
  });

  it('loads account totals with net and subscription settings, and reads only token-visible account transactions', async () => {
    const fetches = vi.fn(async (url: string) => {
      const request = new URL(url);
      if (request.pathname === '/api/v0/accounts') return Response.json({accounts: [{id: 5, platform_account_id: '927', platform: 'onlyfans', custom_label: 'Model A', email: 'private@example.test'}]});
      if (request.pathname.endsWith('/overview-metrics')) return Response.json({earnings_type: 'net', total_revenue: 125, ppv_revenue: 20});
      if (!request.searchParams.has('cursor')) return Response.json({items: [tx('one', 23)], cursor: 'next'});
      return Response.json({items: [tx('one', 23), tx('two', 22)]});
    });
    vi.stubGlobal('fetch', fetches);
    const res = response();
    await handler({method: 'GET', query: {resource: 'model-metrics', days: '7'}}, res);
    expect(res.status).toHaveBeenLastCalledWith(200);
    expect(res.json).toHaveBeenLastCalledWith(expect.objectContaining({accounts: [expect.objectContaining({id: '5', name: 'Model A', current: expect.objectContaining({total_revenue: 125, subs_revenue: null})})]}));
    const urls = fetches.mock.calls.map(([url]) => url);
    expect(urls.filter(url => url.includes('/accounts/927/overview-metrics') && url.includes('earnings_type=net') && url.includes('include_subscription_revenue=true'))).toHaveLength(2);
    expect(JSON.stringify(res.json.mock.lastCall)).not.toContain('private@example.test');

    await handler({method: 'GET', query: {resource: 'model-prices', days: '7', account: '99'}}, res);
    expect(res.status).toHaveBeenLastCalledWith(404);
    expect(fetches).toHaveBeenCalledTimes(3);

    await handler({method: 'GET', query: {resource: 'model-prices', days: '7', account: '5'}}, res);
    expect(res.status).toHaveBeenLastCalledWith(200);
    expect(res.json.mock.lastCall?.[0].currentPrices[2]).toEqual({count: 2, gross: 45});
    expect(fetches).toHaveBeenCalledTimes(5);
  });
});
