import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {fixture} from './syncTestFixtures';
import {rosterSnapshot} from './rosterSnapshot';
import {deliverRoster,scheduledSlot,snapshotHash} from './api/_lib/roster-delivery';
import handler from './api/roster';
import {renderRoster} from './api/_lib/roster-render';
import type {AppState} from './types';

let state:AppState, rows:any[], sends:number;
const session=vi.hoisted(()=>vi.fn(async()=>({role:'owner'})));
vi.mock('./api/_lib/auth',()=>({requireSession:session,readBody:(r:any)=>r.body||{},json:(r:any,status:number,body:any)=>{r.status=status;r.body=body;return body;}}));
vi.mock('./api/_lib/supabase',()=>({getSupabaseClient:async()=>({from:(table:string)=>query(table)})}));
function query(table:string) {
  let action='select',values:any,filters:((r:any)=>boolean)[]=[],limit=Infinity,descending=false;
  const builder:any={
    select:()=>builder,insert:(v:any)=>{action='insert';values=v;return builder;},update:(v:any)=>{action='update';values=v;return builder;},
    eq:(k:string,v:any)=>{filters.push(r=>r[k]===v);return builder;},lt:(k:string,v:any)=>{filters.push(r=>r[k]<v);return builder;},
    order:()=>{descending=true;return builder;},limit:(n:number)=>{limit=n;return builder;},
    single:async()=>run(true),maybeSingle:async()=>run(true),then:(resolve:any,reject:any)=>Promise.resolve(run(false)).then(resolve,reject),
  };
  function run(single:boolean) {
    if(table==='app_storage') return {data:{state},error:null};
    if(action==='insert') {
      if(rows.some(r=>r.request_key===values.request_key || r.status==='sending')) return {data:null,error:{code:'23505'}};
      const row={...values,id:'11111111-1111-4111-8111-111111111111',created_at:new Date().toISOString()};rows.push(row);return {data:row,error:null};
    }
    let result=rows.filter(r=>filters.every(f=>f(r)));
    if(descending) result=result.slice().reverse();result=result.slice(0,limit);
    if(action==='update') result.forEach(r=>Object.assign(r,values));
    return {data:single?result[0]||null:result,error:null};
  }
  return builder;
}
const input=()=>({requestKey:'manual:test-request',periodId:state.selectedPeriodId,snapshot:JSON.stringify(rosterSnapshot(state,state.selectedPeriodId)),image:'data:image/png;base64,aGVsbG8='});
beforeEach(()=>{
  state=fixture();rows=[];sends=0;session.mockResolvedValue({role:'owner'});
  vi.stubEnv('TELEGRAM_CHAT_ID','-123');vi.stubEnv('TELEGRAM_BOT_TOKEN','test');vi.stubEnv('CRON_SECRET','cron-secret');vi.stubEnv('TELEGRAM_ROSTER_WEBHOOK_SECRET','hook-secret');
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{if(url.endsWith('/sendPhoto')) sends++;return new Response(JSON.stringify({ok:true,result:{message_id:123}}));}));
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
describe('Telegram roster delivery',()=>{
  it('stores successful delivery and deduplicates replayed request',async()=>{
    await deliverRoster(input());await deliverRoster(input());
    expect(sends).toBe(1);expect(rows[0].status).toBe('pending_approval');expect(rows[0].message_id).toBe(123);
  });
  it('rejects unsaved snapshots before sending',async()=>{
    await expect(deliverRoster({...input(),snapshot:'outdated'})).rejects.toThrow('ещё не сохранены');expect(sends).toBe(0);expect(rows).toHaveLength(0);
  });
  it('does not retry ambiguous Telegram failure',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>{sends++;throw new Error('timeout secret URL');}));
    await expect(deliverRoster(input())).rejects.toThrow('Telegram');expect(rows[0].status).toBe('unknown');
    await expect(deliverRoster(input())).rejects.toThrow('Предыдущая');expect(sends).toBe(1);
  });
  it('handles Telegram ok:false even with HTTP 200',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({ok:false}))));
    await expect(deliverRoster(input())).rejects.toThrow();expect(rows[0].status).toBe('unknown');
  });
  it('gates cron and webhook with distinct secrets',async()=>{
    for(const action of ['cron','webhook']) {const res:any={};await handler({url:`/api/roster?action=${action}`,method:action==='cron'?'GET':'POST',headers:{}},res);expect(res.status).toBe(401);}
    expect(sends).toBe(0);
  });
  it('rejects unauthorized and stale approvals, accepts designated admin once',async()=>{
    await deliverRoster(input());
    const request=(id:number,messageId=123)=>({url:'/api/roster?action=webhook',method:'POST',headers:{'x-telegram-bot-api-secret-token':'hook-secret'},body:{callback_query:{id:'query',data:`roster:ok:${rows[0].id}`,from:{id,first_name:'Admin'},message:{message_id:messageId,chat:{id:-123}}}}});
    await handler(request(999),{});expect(rows[0].status).toBe('pending_approval');
    await handler(request(8679682362,456),{});expect(rows[0].status).toBe('pending_approval');
    state.priorityModels=['Model'];await handler(request(8679682362),{});expect(rows[0].status).toBe('pending_approval');
    rows[0].snapshot_hash=snapshotHash(state,state.selectedPeriodId);
    await handler(request(8679682362),{});await handler(request(8679682362),{});expect(rows[0].status).toBe('ok');expect(sends).toBe(1);
  });
  it('uses Kyiv local hours in winter, summer and DST transition days',()=>{
    expect(scheduledSlot(new Date('2026-12-03T08:15:00Z'))).toBe('2026-12-03:10');
    expect(scheduledSlot(new Date('2026-07-03T07:15:00Z'))).toBe('2026-07-03:10');
    expect(scheduledSlot(new Date('2026-03-29T07:00:00Z'))).toBe('2026-03-29:10');
    expect(scheduledSlot(new Date('2026-10-25T20:00:00Z'))).toBe('2026-10-25:22');
    expect(scheduledSlot(new Date('2026-12-03T07:15:00Z'))).toBeNull();
  });
  it('renders actual saved roster with bundled Cyrillic font',()=>{
    state.models=['Анкета'];state.accountingPeriods[0].models=['Анкета'];
    const png=renderRoster(state,state.selectedPeriodId);
    expect(png.subarray(1,4).toString()).toBe('PNG');expect(png.length).toBeGreaterThan(5000);
  });
});
