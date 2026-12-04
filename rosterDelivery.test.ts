import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {fixture} from './syncTestFixtures';
import {rosterSnapshot} from './rosterSnapshot';
import {deliverRoster,remindAboutRoster,scheduledSlot,snapshotHash} from './api/_lib/roster-delivery';
import handler from './api/roster';
import {renderRoster,rosterSvg} from './api/_lib/roster-render';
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
    is:(k:string,v:any)=>{filters.push(r=>(r[k]??null)===v);return builder;},not:(k:string,_op:string,v:any)=>{filters.push(r=>(r[k]??null)!==v);return builder;},
    order:()=>{descending=true;return builder;},limit:(n:number)=>{limit=n;return builder;},
    single:async()=>run(true),maybeSingle:async()=>run(true),then:(resolve:any,reject:any)=>Promise.resolve(run(false)).then(resolve,reject),
  };
  function run(single:boolean) {
    if(table==='app_storage') return {data:{state},error:null};
    if(action==='insert') {
      if(rows.some(r=>r.request_key===values.request_key || r.status==='sending')) return {data:null,error:{code:'23505'}};
      const row={...values,id:`11111111-1111-4111-8111-${String(rows.length+1).padStart(12,'0')}`,created_at:new Date().toISOString()};rows.push(row);return {data:row,error:null};
    }
    let result=rows.filter(r=>filters.every(f=>f(r)));
    if(descending) result=result.slice().reverse();result=result.slice(0,limit);
    if(action==='update') result.forEach(r=>Object.assign(r,values));
    return {data:single?result[0]||null:result,error:null};
  }
  return builder;
}
const input=()=>({requestKey:'manual:test-request',periodId:state.selectedPeriodId,snapshot:JSON.stringify(rosterSnapshot(state,state.selectedPeriodId)),image:'data:image/png;base64,aGVsbG8='});
const messages=()=>vi.mocked(fetch).mock.calls.filter(([url])=>String(url).endsWith('/sendMessage')).map(([,options])=>JSON.parse(String(options?.body)));
const approval=(row:any,decision='ok')=>({url:'/api/roster?action=webhook',method:'POST',headers:{'x-telegram-bot-api-secret-token':'hook-secret'},body:{callback_query:{id:'query',data:`roster:${decision}:${row.id}`,from:{id:8679682362,first_name:'Admin'},message:{message_id:row.message_id,chat:{id:-123}}}}});
beforeEach(()=>{
  state=fixture();rows=[];sends=0;session.mockResolvedValue({role:'owner'});
  vi.stubEnv('TELEGRAM_CHAT_ID','-123');vi.stubEnv('TELEGRAM_BOT_TOKEN','test');vi.stubEnv('CRON_SECRET','cron-secret');vi.stubEnv('TELEGRAM_ROSTER_WEBHOOK_SECRET','hook-secret');
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{if(url.endsWith('/sendPhoto')) sends++;return new Response(JSON.stringify({ok:true,result:{message_id:123}}));}));
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.unstubAllEnvs();});
describe('Telegram roster delivery',()=>{
  it('stores successful delivery and deduplicates replayed request',async()=>{
    await deliverRoster(input());await deliverRoster(input());
    expect(sends).toBe(1);expect(rows[0].status).toBe('pending_approval');expect(rows[0].message_id).toBe(123);expect(rows[0].caption).toContain('искать кандидатов');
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
    for(const action of ['cron','remind','webhook']) {const res:any={};await handler({url:`/api/roster?action=${action}`,method:action==='webhook'?'POST':'GET',headers:{}},res);expect(res.status).toBe(401);}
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
  it('replies once per hour, mentions both admins and stops after confirmation',async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date('2026-10-15T08:00:00Z'));
    await deliverRoster(input());
    const cron=async (time:string)=>{
      vi.setSystemTime(new Date(time));
      return handler({url:'/api/roster?action=remind',method:'GET',headers:{authorization:'Bearer cron-secret'}},{setHeader(){}});
    };
    await cron('2026-10-15T08:55:00Z');expect(messages()).toHaveLength(0);
    vi.setSystemTime(new Date('2026-10-15T09:00:00Z'));
    await Promise.all([remindAboutRoster(),remindAboutRoster()]);
    expect(messages()).toHaveLength(1);
    expect(messages()[0]).toMatchObject({chat_id:'-123',reply_parameters:{message_id:123},text:expect.stringMatching(/@adm_viksi_viii.*@adm_rctr[\s\S]*Никто не подтвердил состав[\s\S]*искать кандидатов/)});
    await cron('2026-10-15T09:55:00Z');expect(messages()).toHaveLength(1);
    await cron('2026-10-15T10:00:00Z');expect(messages()).toHaveLength(2);
    await handler(approval(rows[0]),{});
    await cron('2026-10-15T11:00:00Z');expect(messages()).toHaveLength(2);
  });
  it('requests a corrected report after «НЕТ» and then follows the newer report',async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date('2026-10-15T08:00:00Z'));
    await deliverRoster(input());await handler(approval(rows[0],'no'),{});
    expect(rows[0].status).toBe('needs_fix');
    await remindAboutRoster(new Date('2026-10-15T09:00:00Z'));
    expect(messages()[0].text).toContain('отправьте обновлённый состав');
    vi.setSystemTime(new Date('2026-10-15T09:30:00Z'));
    await deliverRoster({...input(),requestKey:'manual:replacement'});rows[1].message_id=124;
    await remindAboutRoster(new Date('2026-10-15T10:00:00Z'));expect(messages()).toHaveLength(1);
    await remindAboutRoster(new Date('2026-10-15T10:30:00Z'));
    expect(messages()[1].reply_parameters.message_id).toBe(124);
  });
  it.each([false,true])('accepts old snapshots with legacy trainee flags (hidden model included: %s)',async includeHiddenModels=>{
    state.accountingPeriods[0].models=['Model',' Левая '];
    state.rosterData=[{id:'older',periodId:state.selectedPeriodId,date:'monthly',shift:'morning',operator:'Admin',models:['Model'],createdAt:'',isTrainee:true}];
    expect(rosterSnapshot(state,state.selectedPeriodId).rows.map(row=>row.model)).toEqual(['Model']);
    await deliverRoster(input());
    const previousHash=snapshotHash(state,state.selectedPeriodId,{includeHiddenModels,includeUnverifiedInternships:true});
    expect(rows[0].snapshot_hash).not.toBe(previousHash);
    rows[0].snapshot_hash=previousHash;
    await handler(approval(rows[0]),{});expect(rows[0].status).toBe('ok');
  });
  it('shows active trainee progress and an unnamed shift only in their own cells',()=>{
    const assignment={periodId:state.selectedPeriodId,date:'monthly',models:['Model'],createdAt:'',isTrainee:true};
    state.rosterData=[
      {...assignment,id:'old',shift:'morning',operator:'Admin'},
      {...assignment,id:'new',shift:'day',operator:'New'},
      {...assignment,id:'unassigned',shift:'night',operator:'СТАЖЕР'},
    ];
    state.operatorInternships=[{id:'new',operator:'New',active:true,updatedAt:''}];
    const cells=rosterSnapshot(state,state.selectedPeriodId).rows[0].cells;
    expect(cells.filter(cell=>cell.trainee).map(cell=>cell.operator)).toEqual(['New']);
    const svg=rosterSvg(state,state.selectedPeriodId);
    expect(svg).toContain('Выбрать имя');
    expect(svg).not.toContain('Проверить стажировку');
    expect(svg.match(/Стажёр · 0\/7/g)).toHaveLength(1);
  });
  it('renders actual saved roster with bundled Cyrillic font',()=>{
    state.models=['Анкета'];state.accountingPeriods[0].models=['Анкета'];
    const png=renderRoster(state,state.selectedPeriodId);
    expect(png.subarray(1,4).toString()).toBe('PNG');expect(png.length).toBeGreaterThan(5000);
  });
});
