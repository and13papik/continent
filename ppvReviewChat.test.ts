import { afterEach, describe, expect, it, vi } from 'vitest';
import handler from './api/onlymonster/analytics';

const auth=vi.hoisted(()=>vi.fn(async()=>({role:'admin'} as {role:string}|null)));
vi.mock('./api/_lib/auth',()=>({
  requireSession:auth,
  readBody:(req:any)=>req.body || {},
  json:(res:any,status:number,payload:unknown)=>res.status(status).json(payload),
}));
vi.mock('./api/_lib/om-store',async importOriginal=>{
  const actual=await importOriginal<typeof import('./api/_lib/om-store')>();
  return {...actual,getOmToken:async()=> 'test-key-valid'};
});
vi.mock('node:timers/promises',()=>({setTimeout:async()=>{}}));

const request=(method='POST',body:unknown={accountId:'110',fanId:'120',messageId:'140'})=>({method,query:{resource:'ppv-review-chat'},body});
const response=()=>({code:0,payload:{} as any,setHeader(){},status(code:number){this.code=code;return this;},json(payload:unknown){this.payload=payload;return this;}});
const account=()=>Response.json({account:{id:'110',platform:'onlyfans'}});
afterEach(()=>{vi.unstubAllGlobals();auth.mockResolvedValue({role:'admin'});});

describe('explicit OnlyFans review chat request',()=>{
  it('requires an authenticated action and rejects invalid IDs without contacting OnlyMonster',async()=>{
    const network=vi.fn();vi.stubGlobal('fetch',network);
    const get=response();await handler(request('GET'),get);expect(get.code).toBe(405);
    const invalid=response();await handler(request('POST',{accountId:'../110',fanId:'120'}),invalid);expect(invalid.code).toBe(400);
    auth.mockResolvedValueOnce(null);
    await handler(request(),response());expect(network).not.toHaveBeenCalled();
  });
  it('loads one anchored chat, deduplicates context and returns plain text without media URLs',async()=>{
    const row=(id:number,at:string)=>({id,created_at:at,is_sent_by_me:true,price:8,is_opened:false,media_count:1,text:'hello<br>&lt;test&gt;',media:[{thumbnail_url:'https://private.invalid/photo'}]});
    const before=row(130,'2026-12-09T08:00:00Z'),after=row(150,'2026-12-09T09:00:00Z');
    const network=vi.fn()
      .mockImplementationOnce(async()=>account())
      .mockImplementationOnce(async()=>Response.json({items:[before]}))
      .mockImplementationOnce(async()=>Response.json({items:[after,before]}));
    vi.stubGlobal('fetch',network);
    const result=response();await handler(request(),result);
    expect(result.code).toBe(200);
    expect(network.mock.calls.map(([url])=>String(url))).toEqual([
      'https://omapi.onlymonster.ai/api/v0/accounts/110',
      'https://omapi.onlymonster.ai/api/v0/accounts/110/chats/120/messages?order=desc&limit=15&message_id=140',
      'https://omapi.onlymonster.ai/api/v0/accounts/110/chats/120/messages?order=asc&limit=15&message_id=140',
    ]);
    expect(result.payload.messages.map((message:any)=>[message.id,message.purchase,message.text])).toEqual([
      ['130','unpaid','hello\n<test>'],['150','unpaid','hello\n<test>'],
    ]);
    expect(JSON.stringify(result.payload)).not.toContain('private.invalid');
  });
  it('reports the required chat permission without retrying',async()=>{
    const network=vi.fn().mockImplementationOnce(async()=>account()).mockImplementationOnce(async()=>new Response(null,{status:403}));
    vi.stubGlobal('fetch',network);
    const result=response();await handler(request(),result);
    expect(result.code).toBe(403);expect(result.payload.error).toContain('onlyfans.messages');expect(network).toHaveBeenCalledTimes(2);
  });
});
