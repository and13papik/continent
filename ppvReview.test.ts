import { describe, expect, it } from 'vitest';
import { getShiftRangeForDate } from './api/_lib/shifts';
import { readTrackerFile, trackerAttempts, trackerDate } from './ppvReview';

describe('Message Tracker import', () => {
  const source='\uFEFFSend Date;Account;Sender;Fan;Fan ID;Price;Purchased;Message ID;Sender Type;Message\r\n'
    +'2026-12-09 23:56:01;Model;Chatter;Fan A;7001;$9,99;No;9001;chatter;"Quoted; text\r\non two lines"\r\n'
    +'2026-12-10 00:01:02;Model;Chatter;Fan A;7001;20;Yes;9002;chatter;One\r\n'
    +'2026-12-10 00:03:00;Model;Chatter;Fan B;7002;10;;9003;chatter;Two\r\n'
    +'2026-12-10 00:03:00;Model;Chatter;Fan B;7002;10;;9003;chatter;Two\r\n'
    +'2026-12-10 00:04:30;Model;Chatter;Fan B;7002;10;No;9004;mass_message;Mass\r\n'
    +'2026-12-10 00:10:30;Model;Chatter;Fan C;7003;Free;No;9005;chatter;Free\r\n';
  it('imports quoted fields, deduplicates messages and distinguishes unknown from unpaid',()=>{
    const file=readTrackerFile(source);
    expect(file.rows[0][9]).toBe('Quoted; text\r\non two lines');
    const result=trackerAttempts(file,file.mapping,'kyiv');
    expect(result?.invalid).toBe(0);
    expect(result?.attempts.map(row=>[row.messageId,row.price,row.purchase])).toEqual([
      ['9003',10,'unknown'],['9002',20,'paid'],['9001',9.99,'unpaid'],
    ]);
    const night=getShiftRangeForDate('2026-12-09',4);
    expect(result?.attempts.every(row=>row.sentAt>=Date.parse(night.start)&&row.sentAt<Date.parse(night.end))).toBe(true);
  });
  it('supports manual mapping and reads numeric IDs from OnlyFans chat links',()=>{
    const file=readTrackerFile('A,B,C,D,E,F\n2026-12-09T05:23:00-05:00,Model,Op,https://onlyfans.com/my/chats/chat/7441,8,No');
    expect(trackerAttempts(file,file.mapping,'utc')).toBeNull();
    const result=trackerAttempts(file,{sentAt:0,account:1,sender:2,fan:3,price:4,purchased:5},'kyiv');
    expect(result?.attempts[0]).toMatchObject({fanId:'7441',sentAt:Date.parse('2026-12-09T10:23:00Z')});
    expect(trackerDate('31.02.2026 10:30','kyiv')).toBeNaN();
  });
});
