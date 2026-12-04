import { createHash, timingSafeEqual } from 'node:crypto';
import { getSupabaseClient } from './supabase.js';
import { rosterSnapshot } from '../../rosterSnapshot.js';
import { renderRoster } from './roster-render.js';
import type { AppState } from '../../types.js';

export const safeEqual = (a: unknown,b: string | undefined) => typeof a==='string' && !!b && Buffer.byteLength(a)===Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
export const snapshotHash = (state:AppState,periodId:string,options?:Parameters<typeof rosterSnapshot>[2]) => createHash('sha256').update(JSON.stringify(rosterSnapshot(state,periodId,options))).digest('hex');
export const matchesRosterSnapshot = (state:AppState, periodId:string, hash:string) =>
  state.accountingPeriods.some(p=>p.id===periodId) &&
  // Keep the buttons usable on messages posted with previous report layouts.
  (hash===snapshotHash(state,periodId) || hash===snapshotHash(state,periodId,{includeUnverifiedInternships:true}) ||
    hash===snapshotHash(state,periodId,{includeHiddenModels:true,includeUnverifiedInternships:true}));
export const escapeHtml = (s:string) => s.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]!));
const confirmationNote = '<b>Важно отмечать актуальность состава.</b> Он меняется каждый день, и по нему мы видим, на какие смены нужно искать кандидатов.';
const reminderRecipients = '<a href="tg://user?id=8679682362">@adm_viksi_viii</a> <a href="tg://user?id=6537516111">@adm_rctr</a>';
const reminderInterval = 60 * 60 * 1000;
export function scheduledSlot(now = new Date()): string | null {
  const parts = new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}).formatToParts(now);
  const value=(key:string)=>parts.find(p=>p.type===key)?.value;
  const hour=value('hour');
  return hour==='10'||hour==='22' ? `${value('year')}-${value('month')}-${value('day')}:${hour}` : null;
}
export async function rosterDb() {
  const db=await getSupabaseClient();
  if (!db) throw new Error('База не настроена');
  return db;
}
export async function savedState(db:Awaited<ReturnType<typeof rosterDb>>):Promise<AppState> {
  const {data,error}=await db.from('app_storage').select('state').eq('id','main').single();
  if(error || !data?.state) throw new Error('Не удалось прочитать сохранённый состав');
  return data.state;
}
export async function telegram(method:string, payload:Record<string,unknown>|FormData) {
  const token=process.env.TELEGRAM_BOT_TOKEN;
  if(!token) throw new Error('Telegram не настроен');
  const form=payload instanceof FormData;
  try {
    const response=await fetch(`https://api.telegram.org/bot${token}/${method}`,{method:'POST',headers:form?undefined:{'Content-Type':'application/json'},body:form?payload:JSON.stringify(payload),signal:AbortSignal.timeout(18000),redirect:'error'});
    const data=await response.json();
    if(!response.ok || !data.ok) throw new Error('Telegram не подтвердил действие');
    return data.result;
  } catch { throw new Error('Telegram не подтвердил действие. Проверьте чат перед повтором.'); }
}
export async function latestDelivery(db:Awaited<ReturnType<typeof rosterDb>>,{periodId,publishedOnly}: {periodId?:string;publishedOnly?:boolean} = {}) {
  let query=db.from('roster_deliveries').select('*').eq('chat_id',process.env.TELEGRAM_CHAT_ID || '');
  if(periodId) query=query.eq('period_id',periodId);
  if(publishedOnly) query=query.not('message_id','is',null);
  const {data,error}=await query.order('created_at',{ascending:false}).limit(1).maybeSingle();
  if(error) throw new Error('Не удалось прочитать статус отправки');
  return data;
}

export async function remindAboutRoster(now = new Date()) {
  if(!process.env.TELEGRAM_CHAT_ID || !process.env.TELEGRAM_BOT_TOKEN) throw new Error('Telegram не настроен');
  const db = await rosterDb();
  const row = await latestDelivery(db,{publishedOnly:true});
  if(!row || !['pending_approval','needs_fix'].includes(row.status)) return {success:true,skipped:'no_unconfirmed_roster'};

  const lastReminder = row.last_reminder_at;
  const lastActivity = Date.parse(lastReminder || row.created_at);
  if(!Number.isFinite(lastActivity) || now.getTime() - lastActivity < reminderInterval) return {success:true,skipped:'not_due'};

  const state = await savedState(db);
  if(!state.accountingPeriods.some(p => p.id===row.period_id && p.status==='open')) return {success:true,skipped:'period_closed'};

  // Reserve this hour before contacting Telegram so concurrent invocations cannot send twice.
  const update = db.from('roster_deliveries').update({last_reminder_at:now.toISOString()}).eq('id',row.id).eq('status',row.status);
  const claim = lastReminder ? update.eq('last_reminder_at',lastReminder) : update.is('last_reminder_at',null);
  const {data:claimed,error} = await claim.select('id').maybeSingle();
  if(error) throw new Error('Не удалось сохранить статус напоминания');
  if(!claimed) return {success:true,skipped:'already_handled'};

  const latest = await latestDelivery(db,{publishedOnly:true});
  if(latest?.id !== row.id || !['pending_approval','needs_fix'].includes(latest.status)) return {success:true,skipped:'already_handled'};

  const instruction = latest.status==='needs_fix' ? 'Нажали «НЕТ». Внесите правки и отправьте обновлённый состав.'
    : matchesRosterSnapshot(state,row.period_id,row.snapshot_hash) ? 'Проверьте состав и нажмите «АКТУАЛЕН» или «НЕТ» в исходном сообщении.'
    : 'Состав на сайте изменился. Отправьте актуальный снимок и подтвердите его.';
  await telegram('sendMessage',{
    chat_id:row.chat_id,
    reply_parameters:{message_id:row.message_id},
    parse_mode:'HTML',
    text:`${reminderRecipients}\n\n⚠️ <b>Никто не подтвердил состав.</b>\n${instruction}\n\n${confirmationNote}`,
  });
  return {success:true,reminded:true};
}
export async function deliverRoster(input:{requestKey:string;periodId:string;image?:string;snapshot?:string;scheduled?:boolean}) {
  const chat=process.env.TELEGRAM_CHAT_ID;
  if(!chat || !process.env.TELEGRAM_BOT_TOKEN) throw new Error('Telegram не настроен');
  const db=await rosterDb();
  const {data:existing,error:readError}=await db.from('roster_deliveries').select('*').eq('request_key',input.requestKey).maybeSingle();
  if(readError) throw new Error('Не удалось проверить повторную отправку');
  if(existing) {
    if(['pending_approval','ok','needs_fix'].includes(existing.status)) return {success:true,duplicate:true};
    throw new Error('Предыдущая отправка ещё не подтверждена. Проверьте Telegram перед повтором.');
  }
  const state=await savedState(db);
  const snapshot=rosterSnapshot(state,input.periodId);
  if(input.snapshot!==undefined && input.snapshot!==JSON.stringify(snapshot)) throw new Error('Изменения состава ещё не сохранены. Дождитесь синхронизации и повторите.');
  if(!snapshot.rows.length) throw new Error('Состав пуст');
  let bytes:Buffer;
  if(input.image) {
    const match=input.image.match(/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/);
    if(!match || input.image.length>3_800_000) throw new Error('Некорректное или слишком большое изображение');
    bytes=Buffer.from(match[2],'base64');
  } else bytes=renderRoster(state,input.periodId);
  const staleLock=await db.from('roster_deliveries').update({status:'unknown',updated_at:new Date().toISOString()}).eq('chat_id',chat).eq('status','sending').lt('created_at',new Date(Date.now()-120000).toISOString());
  if(staleLock.error) throw new Error('Не удалось проверить очередь отправки');
  const caption=`📊 <b>СОСТАВ КОМАНДЫ</b>\nПериод: ${escapeHtml(snapshot.label)}\n\n<b>СОСТАВ АКТУАЛЕН?</b>\n${confirmationNote}`;
  const {data:row,error}=await db.from('roster_deliveries').insert({request_key:input.requestKey,period_id:input.periodId,snapshot_hash:snapshotHash(state,input.periodId),chat_id:chat,caption,status:'sending'}).select('*').single();
  if(error || !row) throw new Error('Отправка уже выполняется или не удалось сохранить её статус.');
  try {
    const form=new FormData();
    form.append('chat_id',chat);
    form.append('photo',new Blob([new Uint8Array(bytes)]),'roster.png');
    form.append('caption',caption); form.append('parse_mode','HTML');
    form.append('reply_markup',JSON.stringify({inline_keyboard:[[{text:'АКТУАЛЕН',callback_data:`roster:ok:${row.id}`},{text:'НЕТ',callback_data:`roster:no:${row.id}`}]]}));
    const message=await telegram('sendPhoto',form);
    if(!Number.isSafeInteger(message?.message_id)) throw new Error('Telegram не вернул номер сообщения');
    const result=await db.from('roster_deliveries').update({status:'pending_approval',message_id:message.message_id,updated_at:new Date().toISOString()}).eq('id',row.id);
    if(result.error) throw new Error('Не удалось сохранить результат отправки');
    return {success:true};
  } catch(error) {
    // Unknown delivery is never retried automatically: Telegram has no idempotency key.
    await db.from('roster_deliveries').update({status:'unknown',updated_at:new Date().toISOString()}).eq('id',row.id).eq('status','sending');
    throw error;
  }
}
