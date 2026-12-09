import React from 'react';
import TestRenderer,{act} from 'react-test-renderer';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import OperatorShiftMetrics from './OperatorShiftMetrics';
import {aggregateShiftOperators,type OperatorShiftReport} from '../operatorShiftMetrics';

let renderer:TestRenderer.ReactTestRenderer;
const report=(date='2026-12-03',shift=2):OperatorShiftReport=>({success:true,date,shiftIndex:shift,generatedAt:'2026-12-03T08:30:00Z',range:{start:'2026-12-03T06:00:00Z',end:'2026-12-03T08:30:00Z',label:'08:00–14:00'},complete:false,partial:false,warnings:[],accounts:[],operators:aggregateShiftOperators([{user_id:1,name:'First',messages_count:100,paid_messages_count:10,sold_messages_count:2,sold_messages_price_sum:50,sold_posts_price_sum:0,tips_amount_sum:0,reply_time_avg:60}],[])});
const button=(text:string)=>renderer.root.findAllByType('button').find(node=>node.children.includes(text))!;
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-03T08:30:00Z'));vi.stubGlobal('fetch',vi.fn(async(url:string)=>{const u=new URL(url,'http://test');return new Response(JSON.stringify(report(u.searchParams.get('date')!,Number(u.searchParams.get('shift')))));}));});
afterEach(()=>{if(renderer)act(()=>renderer.unmount());vi.useRealTimers();vi.unstubAllGlobals();});
const mount=async()=>act(async()=>{vi.stubGlobal('document',{body:{style:{overflow:''}}});renderer=TestRenderer.create(<OperatorShiftMetrics/>,{createNodeMock:el=>el.type==='dialog'?{showModal(){},close(){}}:null});});
describe('manual-only metrics screen',()=>{
  it('loads once, never polls, and filters/details do not trigger more API calls',async()=>{
    await mount();expect(fetch).toHaveBeenCalledTimes(1);expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain('resource=shift-operators');
    await act(async()=>{vi.advanceTimersByTime(180000);});expect(fetch).toHaveBeenCalledTimes(1);
    act(()=>button('Список').props.onClick());act(()=>renderer.root.findByProps({'aria-label':'Найти оператора или анкету'}).props.onChange({target:{value:'First'}}));
    act(()=>renderer.root.findAllByProps({'aria-label':'Статистика First'})[0].props.onClick());expect(fetch).toHaveBeenCalledTimes(1);
    await act(async()=>{button('Обновить').props.onClick();});expect(fetch).toHaveBeenCalledTimes(2);
    await act(async()=>{button('Вчера').props.onClick();});expect(fetch).toHaveBeenCalledTimes(3);expect(String(vi.mocked(fetch).mock.calls[2][0])).toContain('date=2026-12-02');
  });
  it('aborts superseded filters and ignores a late response from the previous shift',async()=>{
    let resolveOld:(response:Response)=>void;
    vi.mocked(fetch).mockImplementationOnce(()=>new Promise(resolve=>{resolveOld=resolve;}));await mount();
    const signal=vi.mocked(fetch).mock.calls[0][1]?.signal;
    await act(async()=>{button('Вчера').props.onClick();});expect(signal?.aborted).toBe(true);
    await act(async()=>{resolveOld(new Response(JSON.stringify(report())));});
    const heading=renderer.root.findByProps({'aria-label':'Итоги выбранной смены'}).findByType('h2');expect(heading.children.join('')).toContain('02.12.2026');
  });
  it('shows a refresh error alongside the old snapshot, never replaces it with fake zeroes',async()=>{
    await mount();vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({success:false,error:'OnlyMonster недоступен'}),{status:502}));
    await act(async()=>{button('Обновить').props.onClick();});
    expect(renderer.root.findByProps({role:'alert'}).children.join('')).toContain('не обновился');expect(renderer.root.findAllByProps({'aria-label':'Статистика First'}).length).toBeGreaterThan(0);
  });
  it('imports just the current shift, hides purchases by default and opens one chat on request',async()=>{
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({...report(),accounts:[{id:'110',name:'Model',avatar:'',platform:'onlyfans'}]}));
    await mount();
    act(()=>button('PPV без покупки').props.onClick());
    const csv=[
      'Send Date,Account,Sender,Fan,Fan ID,Price,Purchased,Message ID',
      '2026-12-03 09:00:00,Model,First,Fan A,123,9,No,400',
      '2026-12-03 09:02:00,Model,Second,Fan B,124,9,Yes,401',
      '2026-12-02 09:00:00,Model,First,Fan C,125,9,No,402',
    ].join('\n');
    const bytes=new TextEncoder().encode(csv);
    await act(async()=>renderer.root.findByProps({'aria-label':'Загрузить выгрузку Message Tracker'}).props.onChange({target:{files:[{size:bytes.length,arrayBuffer:async()=>bytes.buffer}]}}));
    const rows=renderer.root.findAllByProps({className:'ppv-chat-row'});
    expect(rows).toHaveLength(1);
    expect(rows[0].findByType('strong').children).toContain('Fan A');
    act(()=>rows[0].props.onClick());expect(fetch).toHaveBeenCalledTimes(1);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({success:true,partial:false,messages:[{id:'400',at:'2026-12-03T07:00:00Z',outgoing:true,text:'Example',price:9,purchase:'unpaid',attachments:0}]}));
    await act(async()=>button('Открыть диалог').props.onClick());
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetch).mock.calls[1][1]).toMatchObject({method:'POST',body:JSON.stringify({accountId:'110',fanId:'123',messageId:'400'})});
    expect(renderer.root.findByProps({'data-anchor':true}).props.className).toBe('ppv-message');
  });
});
