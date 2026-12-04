import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { modelMonthToDateWindows, modelMonthWindows, modelWindows, summarizeModelTransactions } from './api/_lib/model-metrics';
import { modelPpvContribution, summarizeModelPortfolio, type ModelAudienceSales, type ModelValues } from './modelMetrics';
import { loadMassCampaignPage, loadModelCampaigns } from './api/_lib/model-campaigns';
import { offsetShiftDate } from './operatorHistory';
import handler from './api/onlymonster/analytics';

const mock = vi.hoisted(() => ({token: vi.fn(), campaignKey: vi.fn(), session: vi.fn()}));
vi.mock('./api/_lib/om-store', () => ({getOmToken: mock.token, isPlaceholderToken: (value: string) => !value}));
vi.mock('./api/_lib/auth', () => ({requireSession: mock.session}));
vi.mock('./api/_lib/om-campaign-key', () => ({readOmCampaignKey: mock.campaignKey}));

const response = () => ({setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn()});
const tx = (id: string, value: number | null, type = 'Payment for message', status = 'done', timestamp = '2026-12-01T22:00:00Z') => ({id, amount: value, type, status, timestamp});
const {current, previous} = modelWindows('2026-12-03', 7);

describe('model metrics', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T13:00:00Z'));
    mock.token.mockResolvedValue('synthetic-test-key');
    mock.campaignKey.mockResolvedValue(null);
    mock.session.mockResolvedValue({role: 'owner'});
  });
  afterEach(() => {vi.clearAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});

  it('compares the same number of completed calendar days, including short months and DST', () => {
    expect(modelMonthToDateWindows('2026-03-31')).toMatchObject({
      current:{startDate:'2026-03-01',endDate:'2026-03-28',start:'2026-02-28T22:00:00.000Z'},
      previous:{startDate:'2026-02-01',endDate:'2026-02-28'},
    });
    expect(modelMonthToDateWindows('2026-12-04')).toMatchObject({
      current:{startDate:'2026-12-01',endDate:'2026-12-03'},
      previous:{startDate:'2026-11-01',endDate:'2026-11-03'},
    });
    expect(modelMonthToDateWindows('2026-12-01')).toBeNull();
  });

  it('builds the attention board from completed gross transactions, with no buyer or upstream identifiers', async () => {
    mock.token.mockResolvedValue('attention-production-shape-test');
    const today = '2026-12-03';
    const items = Array.from({length:31},(_,index) => {
      const date = offsetShiftDate(today,index-31);
      return {...tx(`source-${index}`,index < 28 ? 110 : 30,undefined,undefined,`${date}T12:00:00Z`),fan:{id:'sensitive-fan-id'}};
    });
    const provider = vi.fn(async (url: string) => {
      const request = new URL(url);
      if (request.pathname === '/api/v0/accounts') return Response.json({accounts:[{id:5,platform_account_id:'927',platform:'onlyfans',name:'Model A'}]});
      expect(request.pathname).toBe('/api/v0/platforms/onlyfans/accounts/927/transactions');
      return Response.json({items});
    });
    vi.stubGlobal('fetch',provider);
    const res = response();
    await handler({method:'GET',query:{resource:'model-attention'}},res);
    expect(res.status).toHaveBeenLastCalledWith(200);
    const report = res.json.mock.lastCall?.[0];
    expect(report).toMatchObject({checked:1,compared:1,total:1,period:{startDate:'2026-11-30',endDate:'2026-12-02'},
      signals:[{account:{id:'5',name:'Model A'},impact:-240}]});
    expect(JSON.stringify(report)).not.toMatch(/sensitive-fan-id|source-|platformId/);
    await handler({method:'GET',query:{resource:'model-attention'}},res);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it('keeps total revenue available and compares only matched accounts using the length of each month', () => {
    const values = (total_revenue:number) => ({total_revenue} as ModelValues);
    const report = summarizeModelPortfolio({
      success:true, generatedAt:'2026-12-04',
      current:{startDate:'2026-11-01',endDate:'2026-11-30'},
      previous:{startDate:'2026-10-01',endDate:'2026-10-31'},
      accounts:[
        {id:'1',name:'A',avatar:'',current:values(300),previous:values(310)},
        {id:'2',name:'B',avatar:'',current:values(200),previous:null},
        {id:'3',name:'C',avatar:'',current:null,previous:values(30)},
      ],
    });
    expect(report).toMatchObject({net:500,available:2,compared:1,daily:10,previousDaily:10,delta:-10,drops:[{id:'1'}]});
  });

  it('splits PPV revenue change into buyer count, repeat purchase frequency, and price without losing cents', () => {
    const audience = (buyers:number,purchasesPerBuyer:number): ModelAudienceSales => ({
      buyers,purchasesPerBuyer,repeatBuyerShare:null,topThreeGrossShare:null,firstPrices:[],
    });
    const report = {
      partial:false,unknownAmounts:0,
      currentPrices:[{count:24,gross:288.01}],previousPrices:[{count:20,gross:200}],
      audience:audience(8,3),previousAudience:audience(10,2),
    };
    const result = modelPpvContribution(report)!;
    expect(result.delta).toBe(88.01);
    expect(result.factors).toMatchObject([
      {key:'buyers',amount:expect.any(Number)},{key:'frequency',amount:expect.any(Number)},{key:'check',amount:expect.any(Number)},
    ]);
    expect(result.factors[0].amount).toBeLessThan(0);
    expect(result.factors[1].amount).toBeGreaterThan(0);
    expect(result.factors[2].amount).toBeGreaterThan(0);
    expect(result.factors.reduce((sum,row) => sum+Math.round(row.amount*100),0)).toBe(8801);
    expect(modelPpvContribution({...report,audience:null})?.factors.map(row=>row.key)).toEqual(['count','check']);
    expect(modelPpvContribution({...report,previousPrices:[]})?.factors).toEqual([{key:'activity',amount:288.01}]);
    expect(modelPpvContribution({...report,unknownAmounts:1})).toBeNull();
    expect(modelPpvContribution({...report,partial:true})).toBeNull();
  });

  it('resumes ordinary campaign history with stable keys and keeps each date window independent', async () => {
    const stamp = '2026-11-29T04:30:00.000Z';
    const item = (id: string, created_at = stamp) => ({
      id, status:'done', created_at, message:{price_gross:15},
      stats:{sent_messages_count:80, viewed_messages_count:10, purchased_messages_count:3, purchased_amount_gross:45},
    });
    const request = vi.fn(async (path: string) => {
      const {searchParams} = new URL(path,'https://example.test');
      if (searchParams.get('to') === current.end) return {items:[item('overlap'), item('future',current.end)],has_more:true};
      expect(searchParams.get('to')).toBe(stamp);
      return {items:[item('overlap'), item('older','2026-11-27T00:00:00Z'), item('outside','2026-11-19T00:00:00Z')],has_more:true};
    });
    const initial = await loadMassCampaignPage('5',current,current.end,request);
    expect(initial).toMatchObject({next:stamp,scanned:1,partial:false});
    const resumed = await loadMassCampaignPage('5',current,initial.next!,request);
    expect(resumed).toMatchObject({next:null,scanned:2,partial:false});
    expect(resumed.entries[0].key).toBe(initial.entries[0].key);
    expect(JSON.stringify(resumed)).not.toContain('overlap');
  });

  it('preserves the cursor after consecutive provider timeouts', async () => {
    const request = vi.fn().mockRejectedValue(new DOMException('Timed out','TimeoutError'));
    const result = await loadMassCampaignPage('5',current,current.end,request);
    expect(result).toMatchObject({entries:[],next:current.end,partial:true,retryable:true});
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('counts recalled paid campaigns when delivery is documented and explains missing price rows', async () => {
    const sent = {sent_messages_count:80, viewed_messages_count:10, purchased_messages_count:3, purchased_amount_gross:45};
    const noSales = {...sent,purchased_messages_count:0,purchased_amount_gross:0};
    const row = (id: string, price_gross: number | null, stats: Partial<typeof sent>, status = 'done') =>
      ({id,status,created_at:'2026-11-29T04:30:00Z',message:{price_gross},stats});
    const request = async () => ({has_more:false,items:[
      row('recalled',15,sent,'unsent'),
      row('recalled-before-delivery',22,{...noSales,sent_messages_count:0},'unsent'),
      row('free',0,noSales),
      row('unknown',null,sent),
      row('contradictory',0,sent),
      row('missingStats',18,{}),
    ]});
    const page = await loadMassCampaignPage('5',current,current.end,request);
    expect(page.partial).toBe(false);
    expect(page.entries).toMatchObject([{price:15,counts:{sent:80,purchased:3,gross:45},recalled:true}]);
    expect(page.excluded?.map(item => item.reason)).toEqual(['delivery','free','price','price','statistics']);
  });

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
    mock.session.mockResolvedValueOnce({role: 'admin'});
    await handler({method: 'GET', query: {resource: 'model-campaigns', days: '7', account: '5'}}, res);
    expect(res.status).toHaveBeenLastCalledWith(403);
    mock.session.mockResolvedValueOnce({role:'admin'});
    await handler({method:'GET',query:{resource:'model-attention'}},res);
    expect(res.status).toHaveBeenLastCalledWith(403);
    await handler({method: 'POST', query: {resource: 'model-prices', days: '7', account: '1'}}, res);
    expect(res.status).toHaveBeenLastCalledWith(405);
    expect(mock.token).not.toHaveBeenCalled();
  });

  it('compares full calendar months of different lengths, and ignores transactions in any gap', () => {
    const adjacent = modelMonthWindows('2026-12-03', '2026-11', '2026-10')!;
    expect(adjacent.current).toMatchObject({startDate:'2026-11-01', endDate:'2026-11-30'});
    expect(adjacent.previous).toMatchObject({startDate:'2026-10-01', endDate:'2026-10-31'});
    const gap = modelMonthWindows('2026-12-03', '2026-11', '2026-09')!;
    const transactions = [tx('gap', 50, undefined, undefined, '2026-10-02T00:00:00Z'), tx('previous', 40, undefined, undefined, '2026-09-10T00:00:00Z'), tx('current', 12, undefined, undefined, '2026-11-02T00:00:00Z')];
    const report = summarizeModelTransactions(transactions, gap.current, gap.previous);
    expect(report.days).toHaveLength(30);
    expect(report.previousDays).toHaveLength(30);
    expect(report.previousPrices[3]).toEqual({gross:40,count:1});
    expect(modelMonthWindows('2026-12-03', '2026-12', '2026-10')).toBeNull();
    expect(modelMonthWindows('2026-12-03', '2026-10', '2026-10')).toBeNull();
    expect(modelMonthWindows('2026-12-03', '2026-13', '2026-10')).toBeNull();
  });

  it('counts unique PPV buyers and assigns each to their earliest paid message within the period', () => {
    const purchases = [
      {...tx('later', 40, undefined, undefined, '2026-12-01T22:30:00Z'), fanId: 'fan1'},
      {...tx('earlier', 15), fanId: 'fan1'},
      {...tx('unrelated', 200, 'Tip from'), fanId: 'fan1'},
      {...tx('another-fan', 25), fanId: 'fan2'},
      {...tx('prior', 80, undefined, undefined, '2026-11-24T05:30:00Z'), fanId: 'fan1'},
    ];
    const result = summarizeModelTransactions(purchases, current, previous);
    expect(result.audience).toMatchObject({buyers: 2, purchasesPerBuyer: 1.5, repeatBuyerShare: 50, firstPrices: [{price: 15, buyers: 1}, {price: 25, buyers: 1}]});
    expect(result.previousAudience?.firstPrices).toEqual([{price: 80, buyers: 1}]);
    expect(JSON.stringify(result)).not.toContain('fan1');
    expect(summarizeModelTransactions([...purchases, tx('unlinked', 5)], current, previous).audience).toBeNull();
  });

  it('separates mass message views from priority purchases and ignores later steps and duplicate sends', async () => {
    const mass = {id:'mass',status:'done',created_at:'2026-11-29T04:30:00Z',message:{price_gross:15},stats:{sent_messages_count:80,viewed_messages_count:10,purchased_messages_count:3,purchased_amount_gross:45}};
    const first = {id:'first',status:'sent',created_at:'2026-11-27T04:30:00Z',messages:[{step:1,price_gross:25},{step:0,price_gross:10}],stats:{sent_messages_count:110,viewed_messages_count:20,purchased_messages_count:5,purchased_amount_gross:50}};
    const request = vi.fn(async (path: string) => path.includes('/mass-messages') ? {items:[mass,mass],has_more:false} : {items:[first,{...first,id:'free-first',messages:[{step:0,price_gross:0},{step:1,price_gross:25}]}],has_more:false});
    const result = await loadModelCampaigns('5', current, previous, request);
    expect(result.mass.rows).toEqual([{price:15,current:{campaigns:1,sent:80,opened:10,purchased:3,gross:45},previous:null}]);
    expect(result.first.rows).toEqual([{price:10,current:{campaigns:1,sent:110,opened:null,purchased:5,gross:50},previous:null}]);
    expect(JSON.stringify(result)).not.toContain('free-first');
  });

  it('distinguishes a missing campaign scope from an account access error without leaking provider details', async () => {
    mock.token.mockResolvedValue('campaign-access-test-key');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/api/v0/accounts') return Response.json({accounts: [{id: 5, platform_account_id: '927', platform: 'onlyfans'}]});
      return Response.json(path.includes('priority') ? {message: 'Untrusted details'} : {code: 'API_KEY_PERMISSION_DENIED', message: 'Untrusted details'}, {status:403});
    }));
    const res = response();
    await handler({method: 'GET', query:{resource:'model-campaigns', days:'7', account:'5'}}, res);
    expect(res.status).toHaveBeenLastCalledWith(200);
    const payload = res.json.mock.lastCall?.[0];
    expect(payload.mass).toMatchObject({partial:true, rows:[],error:expect.stringContaining('mass_messages.view')});
    expect(payload.first).toMatchObject({partial:true, rows:[],error:expect.stringContaining('и доступ ключа')});
    expect(JSON.stringify(payload)).not.toContain('Untrusted details');
  });

  it('starts ordinary campaign history at the selected cut-off and retries a slow page with a smaller limit', async () => {
    const mass = {id:'mass',status:'done',created_at:'2026-11-29T04:30:00Z',message:{price_gross:15},stats:{sent_messages_count:80,viewed_messages_count:10,purchased_messages_count:3,purchased_amount_gross:45}};
    const request = vi.fn(async (path: string) => {
      const {pathname, searchParams} = new URL(path, 'https://example.test');
      if (!pathname.endsWith('/mass-messages')) return {items:[], has_more:false};
      expect(searchParams.get('to')).toBe(current.end);
      if (searchParams.get('limit') === '25') throw new DOMException('Timed out','TimeoutError');
      expect(searchParams.get('limit')).toBe('5');
      return {items:[mass], has_more:false};
    });
    const result = await loadModelCampaigns('5', current, previous, request);
    expect(result.mass).toMatchObject({partial:false, rows:[{price:15,current:{campaigns:1}}]});
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('uses the dedicated key only for campaigns and reloads the report after key rotation', async () => {
    mock.token.mockResolvedValue('primary-for-key-separation');
    mock.campaignKey.mockResolvedValue('campaign-one');
    const fetches = vi.fn(async (url: string, init?: RequestInit) => {
      const {pathname} = new URL(url);
      if (pathname === '/api/v0/accounts') return Response.json({accounts:[{id:5, platform_account_id:'927', platform:'onlyfans'}]});
      if (pathname.endsWith('/overview-metrics')) return Response.json({earnings_type:'net', total_revenue:125});
      return Response.json({items:[], has_more:false});
    });
    vi.stubGlobal('fetch', fetches);
    const res = response();
    const req = {method:'GET', query:{resource:'model-campaigns', days:'7', account:'5'}};
    await handler(req, res);
    expect(res.status).toHaveBeenLastCalledWith(200);
    const firstCallCount = fetches.mock.calls.length;
    await handler(req, res);
    expect(fetches).toHaveBeenCalledTimes(firstCallCount);
    mock.campaignKey.mockResolvedValue('campaign-two');
    await handler(req, res);
    await handler({method:'GET', query:{resource:'model-metrics', days:'7'}}, res);
    expect(res.status).toHaveBeenLastCalledWith(200);
    const requests = fetches.mock.calls.map(([url, init]) => [new URL(url).pathname, new Headers(init?.headers).get('x-om-auth-token')] as const);
    expect(requests.filter(([path]) => path.includes('mass-message')).map(([, token]) => token))
      .toEqual(['campaign-one', 'campaign-one', 'campaign-two', 'campaign-two']);
    expect(requests.filter(([path]) => path === '/api/v0/accounts' || path.endsWith('/overview-metrics')).map(([, token]) => token))
      .toEqual(Array(3).fill('primary-for-key-separation'));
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
