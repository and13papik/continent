import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {rosterHistoryEvent} from './rosterHistory';
import {readRosterHistory} from './api/_lib/roster-history';
vi.mock('./api/_lib/supabase',()=>({getSupabaseCredentials:async()=>({url:'https://database.invalid',key:'server-secret'})}));
const event={id:'99',created_at:'2026-12-03T08:00:00Z',actor_username:'admin',actor_role:'admin',action:'update',period_id:'month-2026-12',collection:'accountingPeriods'};
const res=()=>({code:0,body:null as any,setHeader(){},status(code:number){this.code=code;return this;},json(body:any){this.body=body;return body;}});
beforeEach(()=>vi.stubGlobal('fetch',vi.fn(async()=>new Response('[]'))));
afterEach(()=>vi.unstubAllGlobals());
describe('roster history privacy and pagination',()=>{
  it('exposes only composition changes from period records',()=>{
    const result=rosterHistoryEvent({...event,before_value:{models:['A'],modelRates:{of:25},admins:[{name:'Owner',rate:90}]},after_value:{models:['B'],modelRates:{of:30},admins:[{name:'Owner',rate:95}]}});
    expect(result?.changes).toEqual([{field:'Анкеты',before:'A',after:'B'}]);
    expect(JSON.stringify(result)).not.toMatch(/Owner|modelRates|95/);
    expect(rosterHistoryEvent({...event,before_value:{models:['A'],modelRates:{of:25}},after_value:{models:['A'],modelRates:{of:30}}})).toBeNull();
  });
  it('never exposes other collections or arbitrary roster fields',()=>{
    expect(rosterHistoryEvent({...event,collection:'ownerExpenses',after_value:{amount:100}})).toBeNull();
    const result=rosterHistoryEvent({...event,collection:'rosterData',before_value:{operator:'A',models:['M'],shift:'morning'},after_value:{operator:'B',models:['M'],shift:'day',secret:'hidden'}});
    expect(result?.changes).toEqual([{field:'Оператор',before:'A',after:'B'},{field:'Смена',before:'Утро',after:'День'}]);
    expect(JSON.stringify(result)).not.toContain('hidden');
  });
  it('fixes the collection allowlist even when client requests financial data',async()=>{
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify([{...event,before_value:{models:['A']},after_value:{models:['B'],ownerExpenses:'private'}}])));
    const response=res();await readRosterHistory({url:'/api/roster?action=history&periodId=month-2026-12&collection=ownerExpenses'},response);
    expect(response.code).toBe(200);expect(JSON.stringify(response.body)).not.toContain('private');
    const url=new URL(String(vi.mocked(fetch).mock.calls[0][0]));expect(url.searchParams.get('collection')).not.toContain('ownerExpenses');expect(url.searchParams.get('or')).toBe('(period_id.eq.month-2026-12,period_id.is.null)');
  });
  it.each(['periodId=x),period_id.neq.x','periodId=x&cursor=1e2','periodId=x&cursor=9223372036854775808'])('rejects invalid filters %s',async q=>{
    const response=res();await readRosterHistory({url:'/api/roster?'+q},response);expect(response.code).toBe(400);expect(fetch).not.toHaveBeenCalled();
  });
  it('keeps a cursor when a page contains only irrelevant financial period edits',async()=>{
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(Array.from({length:31},(_,i)=>({...event,id:String(100-i),before_value:{modelRates:25},after_value:{modelRates:30}})))));
    const response=res();await readRosterHistory({url:'/api/roster?periodId=month-2026-12'},response);expect(response.body).toEqual({events:[],nextCursor:'71'});
  });
  it('shows a real error instead of an empty successful list',async()=>{
    vi.mocked(fetch).mockResolvedValue(new Response('server-secret',{status:500}));const response=res();await readRosterHistory({url:'/api/roster?periodId=month-2026-12'},response);expect(response.code).toBe(502);expect(JSON.stringify(response.body)).not.toContain('secret');
  });
});
