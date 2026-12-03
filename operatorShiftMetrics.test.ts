import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { aggregateShiftOperators, shiftMetricTotal } from './operatorShiftMetrics';
import { loadOperatorShiftReport, validShiftSelection } from './api/_lib/operator-shift-report';
import handler from './api/onlymonster/analytics';
const mocks=vi.hoisted(()=>({token:vi.fn(),session:vi.fn()}));
vi.mock('./api/_lib/om-store',()=>({getOmToken:mocks.token,isPlaceholderToken:(value:string)=>!value}));
vi.mock('./api/_lib/auth',()=>({requireSession:mocks.session}));
const metric=(extra:Record<string,unknown>={})=>({user_id:1,creator_id:10,messages_count:100,paid_messages_count:10,sold_messages_count:2,sold_messages_price_sum:50,sold_posts_price_sum:10,tips_amount_sum:40,reply_time_avg:60,reply_time_count:10,...extra});
let tokenIndex=0;
beforeEach(()=>{mocks.session.mockResolvedValue({role:'admin'});mocks.token.mockResolvedValue(`test-token-${++tokenIndex}`);});
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();vi.clearAllMocks();});
const response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status});

describe('manual operator shift metrics',()=>{
  it('aggregates income, PPV and reply averages with provider weights; retains sale-only operators',()=>{
    const rows=[metric(),metric({creator_id:11,messages_count:20,reply_time_avg:120,reply_time_count:30}),metric({user_id:2,messages_count:0})];
    const operators=aggregateShiftOperators(rows,[{id:'1',name:'Named operator',avatar:''}]);
    expect(operators[0]).toMatchObject({name:'Named operator',messages_count:120,earnings:160,reply_time_avg:105,creator_ids:['10','11']});
    expect(operators[1]).toMatchObject({messages_count:0,earnings:80});expect(shiftMetricTotal(operators,'earnings')).toBe(240);
  });
  it('preserves unknown amounts and refuses to average averages without weights',()=>{
    const operators=aggregateShiftOperators([metric({tips_amount_sum:undefined,reply_time_count:undefined}),metric({creator_id:11,reply_time_count:undefined})],[]);
    expect(operators[0].earnings).toBeNull();expect(operators[0].reply_time_avg).toBeNull();expect(shiftMetricTotal(operators,'earnings')).toBeNull();
  });
  it('validates shifts and dates before contacting the provider',async()=>{
    for(const [date,shift]of [['2026-02-31',1],['bad',1],['2026-12-01',0],['2026-12-01',['1','2']]])expect(validShiftSelection(date,shift)).toBe(false);
    await expect(loadOperatorShiftReport('bad',1)).rejects.toThrow();expect(mocks.token).not.toHaveBeenCalled();
  });
  it('fetches only metrics and identities, caps an unfinished shift and deduplicates requests',async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-03T08:30:00Z'));
    const calls:URL[]=[];vi.stubGlobal('fetch',vi.fn(async (url:string)=>{const u=new URL(url);calls.push(u);return response(u.pathname.endsWith('/users/metrics')?[metric()]:u.pathname.endsWith('/members')?[{id:1,custom_name:'Operator'}]:[{id:10,name:'Model',avatar:'https://images.invalid/model.jpg'}]);}));
    const [report,duplicate]=await Promise.all([loadOperatorShiftReport('2026-12-03',2),loadOperatorShiftReport('2026-12-03',2)]);
    expect(report).toBe(duplicate);expect(report.range).toMatchObject({start:'2026-12-03T06:00:00.000Z',end:'2026-12-03T08:30:00.000Z'});
    expect(report.complete).toBe(false);expect(report.accounts[0].name).toBe('Model');expect(report.operators[0].name).toBe('Operator');
    expect(calls.map(u=>u.pathname).sort()).toEqual(['/api/v0/accounts','/api/v0/members','/api/v0/users/metrics']);
    expect(calls.find(u=>u.pathname.endsWith('/users/metrics'))?.searchParams.get('to')).toBe(report.range.end);
    expect(await loadOperatorShiftReport('2026-12-03',2)).toBe(report);expect(calls).toHaveLength(3);
  });
  it('uses the entire evening interval across midnight and handles the DST boundary',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>response([])));
    const report=await loadOperatorShiftReport('2026-10-24',4,new Date('2026-12-03T12:00:00Z'));
    expect(report.range).toMatchObject({start:'2026-10-24T17:00:00.000Z',end:'2026-10-24T23:00:00.000Z'});expect(report.complete).toBe(true);
    const transition=await loadOperatorShiftReport('2026-10-25',1,new Date('2026-12-03T12:00:00Z'));
    expect(Date.parse(transition.range.end)-Date.parse(transition.range.start)).toBe(7*3600000);
  });
  it('marks a failed later page as partial, without inventing full totals',async()=>{
    vi.stubGlobal('fetch',vi.fn(async (url:string)=>{const u=new URL(url);return u.pathname.endsWith('/users/metrics')?(u.searchParams.get('offset')==='0'?response(Array.from({length:100},()=>metric())):response({},503)):response([]);}));
    const report=await loadOperatorShiftReport('2026-12-01',1);expect(report.partial).toBe(true);expect(report.warnings.join(' ')).toContain('частично');
  });
  it('fails a first-page error instead of showing an empty successful shift',async()=>{
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>response({},url.includes('users/metrics')?401:200)));
    await expect(loadOperatorShiftReport('2026-12-01',1)).rejects.toThrow('API-ключ');
  });
  it('does not request future shifts',async()=>{
    const report=await loadOperatorShiftReport('2030-01-01',1);expect(report.operators).toEqual([]);expect(mocks.token).not.toHaveBeenCalled();
  });
  it('authorizes before requests and rejects old live/deep-analysis resources and writes',async()=>{
    const res:any={setHeader:vi.fn(),status:vi.fn().mockReturnThis(),json:vi.fn()};
    mocks.session.mockResolvedValueOnce(null);await handler({method:'GET',query:{resource:'shift-operators'}},res);expect(mocks.token).not.toHaveBeenCalled();expect(res.json).not.toHaveBeenCalled();
    for(const resource of ['earnings','shift-comparison','operator-deep-stats','account-detail']){await handler({method:'GET',query:{resource}},res);expect(res.status).toHaveBeenLastCalledWith(503);}
    await handler({method:'POST',query:{resource:'shift-operators'}},res);expect(res.status).toHaveBeenLastCalledWith(405);
    await handler({method:'GET',query:{resource:'shift-operators',date:'bad',shift:'1'}},res);expect(res.status).toHaveBeenLastCalledWith(400);expect(mocks.token).not.toHaveBeenCalled();
  });
});
