import { json, readBody, requireSession } from './_lib/auth.js';
import { deliverRoster, escapeHtml, latestDelivery, matchesRosterSnapshot, remindAboutRoster, rosterDb, safeEqual, savedState, scheduledSlot, telegram } from './_lib/roster-delivery.js';
import { renderRoster } from './_lib/roster-render.js';
import {readRosterHistory} from './_lib/roster-history.js';
import {rosterSnapshot} from '../rosterSnapshot.js';

export default async function handler(req:any,res:any) {
  const query=new URL(req.url || '/', 'https://dashboard.invalid').searchParams;
  const action=query.get('action') || 'status';
  try {
    if(action==='webhook') return await webhook(req,res);
    if(action==='cron' || action==='remind') {
      if(req.method!=='GET') return json(res,405,{error:'Method not allowed'});
      if(!safeEqual(req.headers?.authorization,process.env.CRON_SECRET ? `Bearer ${process.env.CRON_SECRET}` : undefined)) return json(res,401,{error:'Unauthorized'});
      res.setHeader('Cache-Control','no-store');
      if(action==='remind') return json(res,200,await remindAboutRoster());
      const slot=scheduledSlot();
      if(!slot) return json(res,200,{success:true,skipped:'outside_schedule'});
      const hook=await telegram('getWebhookInfo',{});
      if(hook.url!==`${process.env.APP_ORIGIN}/api/roster?action=webhook`) return json(res,200,{success:true,skipped:'webhook_not_configured'});
      const db=await rosterDb(),state=await savedState(db);
      const today=slot.slice(0,10);
      // Use the actual calendar period; never a browser's last selected archive.
      const periods=state.accountingPeriods.filter(p=>p.status==='open' && p.startAt.slice(0,7)===today.slice(0,7));
      if(periods.length!==1) return json(res,200,{success:true,skipped:'no_current_open_period'});
      return json(res,200,await deliverRoster({requestKey:`scheduled:${slot}`,periodId:periods[0].id,scheduled:true}));
    }
    const user=await requireSession(req,res,action==='config' || action==='preview');
    if(!user) return;
    if(action==='history' && req.method==='GET') return readRosterHistory(req,res);
    if(action==='preview' && req.method==='GET') {
      const state=await savedState(await rosterDb());
      const image=renderRoster(state,query.get('periodId') || state.selectedPeriodId);
      res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','image/png');
      return res.status(200).send(image);
    }
    if(action==='status' && req.method==='GET') {
      const periodId=query.get('periodId');
      if(periodId && !/^[\w:-]{1,150}$/.test(periodId)) return json(res,400,{error:'Некорректный период'});
      const db=await rosterDb(),row=await latestDelivery(db,{periodId:periodId || undefined});
      let stale=false;
      let savedSnapshot:string|undefined;
      if(row) {const state=await savedState(db);stale=!matchesRosterSnapshot(state,row.period_id,row.snapshot_hash);if(state.accountingPeriods.some(p=>p.id===row.period_id))savedSnapshot=JSON.stringify(rosterSnapshot(state,row.period_id));}
      return json(res,200,{success:true,rosterState:row?{status:row.status,stale,needsFix:row.status==='needs_fix',actor:row.actor,createdAt:row.created_at,updatedAt:row.updated_at,periodId:row.period_id,source:row.request_key.startsWith('scheduled:')?'scheduled':'manual',savedSnapshot}:null});
    }
    if(action==='send' && req.method==='POST') {
      const body=readBody(req);
      if(!body || !/^[a-zA-Z0-9-]{16,80}$/.test(body.requestId) || typeof body.periodId!=='string' || typeof body.snapshot!=='string' || typeof body.image!=='string') return json(res,400,{error:'Некорректные данные отправки'});
      return json(res,200,await deliverRoster({requestKey:`manual:${body.requestId}`,periodId:body.periodId,image:body.image,snapshot:body.snapshot}));
    }
    if(action==='config' && ['GET','POST'].includes(req.method)) {
      const url=`${process.env.APP_ORIGIN}/api/roster?action=webhook`;
      const info=await telegram('getWebhookInfo',{});
      if(req.method==='POST') {
        if(!process.env.TELEGRAM_ROSTER_WEBHOOK_SECRET) return json(res,503,{error:'Секрет webhook не настроен'});
        if(info.url && info.url!==url) return json(res,409,{error:'У бота уже настроен другой webhook. Он сохранён.'});
        await telegram('setWebhook',{url,secret_token:process.env.TELEGRAM_ROSTER_WEBHOOK_SECRET,allowed_updates:['callback_query'],drop_pending_updates:false});
      }
      return json(res,200,{success:true,configured:req.method==='POST'||info.url===url,pendingUpdates:info.pending_update_count,lastError:info.last_error_message || null});
    }
    return json(res,405,{error:'Method not allowed'});
  } catch(error) {
    // Only controlled errors: provider tokens, URLs and database details stay server-side.
    const message=error instanceof Error && !/https?:|postgres|supabase|token/i.test(error.message) ? error.message : 'Не удалось обработать запрос состава';
    return json(res,502,{success:false,error:message});
  }
}

async function webhook(req:any,res:any) {
  if(req.method!=='POST') return json(res,405,{error:'Method not allowed'});
  if(!safeEqual(req.headers?.['x-telegram-bot-api-secret-token'],process.env.TELEGRAM_ROSTER_WEBHOOK_SECRET)) return json(res,401,{error:'Unauthorized'});
  const callback=readBody(req)?.callback_query;
  const match=typeof callback?.data==='string' && callback.data.match(/^roster:(ok|no):([0-9a-f-]{36})$/);
  if(!match) return json(res,200,{ok:true});
  const answer=async(text:string)=>{await telegram('answerCallbackQuery',{callback_query_id:callback.id,text});return json(res,200,{ok:true});};
  if(String(callback.message?.chat?.id)!==process.env.TELEGRAM_CHAT_ID) return answer('Сообщение из другого чата.');
  const allowed=(process.env.TELEGRAM_ROSTER_APPROVERS || '8679682362,6537516111').split(',').map(s=>s.trim());
  if(!allowed.includes(String(callback.from?.id))) return answer('Подтверждать состав могут только назначенные администраторы.');
  const db=await rosterDb(),row=await latestDelivery(db,{publishedOnly:true});
  if(!row || row.id!==match[2] || row.message_id!==callback.message?.message_id) return answer('Это устаревший состав. Используйте последнее сообщение.');
  const state=await savedState(db);
  if(!matchesRosterSnapshot(state,row.period_id,row.snapshot_hash)) return answer('Состав уже изменён на сайте. Отправьте актуальный снимок.');
  const target=match[1]==='ok'?'ok':'needs_fix';
  if(row.status!=='pending_approval' && row.status!==target) return answer('Ответ уже принят. Для изменения отправьте новый состав.');
  const actor=String(callback.from?.first_name || callback.from?.username || 'Администратор').slice(0,80);
  if(row.status==='pending_approval') {
    const {data,error}=await db.from('roster_deliveries').update({status:target,actor,updated_at:new Date().toISOString()}).eq('id',row.id).eq('status','pending_approval').select('id');
    if(error) throw new Error('Не удалось сохранить подтверждение');
    if(!data?.length) return answer('Другой ответ уже принят.');
  }
  // Retry-safe: repeating a webhook does not change the stored decision.
  const label=target==='ok'?'✅ Состав подтверждён':'⚠️ Состав требует исправления';
  try {await telegram('editMessageCaption',{chat_id:row.chat_id,message_id:row.message_id,caption:`${row.caption}\n\n${label}: ${escapeHtml(row.actor || actor)}`,parse_mode:'HTML',reply_markup:{inline_keyboard:[]}});} catch { /* Decision is persisted even if the old Telegram message cannot be edited. */ }
  return answer(label);
}
