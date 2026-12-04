import { timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { json, readBody, requireSession } from '../_lib/auth.js';
import { getSupabaseClient } from '../_lib/supabase.js';
import { modelAccountExists } from '../_lib/model-metrics.js';
import { modelCheckCampaignToken, readCheckCampaignCounters, recentCheckCampaigns } from '../_lib/model-check-campaigns.js';
import { campaignSlots, canMoveModelCheck, checkpointHours, checkpointStatus, checkpointTime, type CheckCampaignKind, type CheckSnapshot, type ModelCheck } from '../../modelChecks.js';

const journal = 'om_model_checks', archive = 'om_model_check_snapshots';
const fields = 'id,account_id,title,plan,status,revision,outcome,result,source_id,campaigns,created_at';
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const unavailable = 'Журнал проверок временно недоступен.';
const conflict = 'Проверка уже изменена. Обновите журнал.';
const outcomes = ['promising','no_improvement','inconclusive'];
const text = (value: unknown, length: number) => typeof value === 'string' && value.trim().length <= length ? value.trim() : '';

function cronAuthorized(value: unknown) {
  const secret = process.env.CRON_SECRET;
  if (!secret || typeof value !== 'string') return false;
  const header = Buffer.from(value), expected = Buffer.from(`Bearer ${secret}`);
  return header.length === expected.length && timingSafeEqual(header,expected);
}

async function snapshotsFor(db: SupabaseClient, ids: string[]) {
  if (ids.length === 0) return [];
  const result = await db.from(archive).select('*').in('check_id',ids);
  if (result.error) throw Error(unavailable);
  return result.data as CheckSnapshot[];
}

async function collectDue(db: SupabaseClient) {
  const clock = Date.now();
  const {data,error} = await db.from(journal).select(`${fields},next_capture_at`).eq('status','active')
    .lte('next_capture_at',new Date(clock).toISOString()).order('next_capture_at').limit(6);
  if (error) throw Error(unavailable);
  const checks = data as (ModelCheck & {next_capture_at:string})[];
  if (!checks.length) return {checked:0,saved:0};
  const token = await modelCheckCampaignToken();
  const snapshots = await snapshotsFor(db,checks.map(item => item.id));
  let saved = 0;
  for (let index = 0; index < checks.length; index += 2) {
    await Promise.all(checks.slice(index,index+2).map(async item => {
      if (!item.campaigns) return;
      const todo = campaignSlots.flatMap(slot => checkpointHours.flatMap(hours => {
        const campaign = item.campaigns![slot];
        if (snapshots.some(row => row.check_id === item.id && row.slot === slot && row.hours === hours)
          || checkpointStatus(campaign.referenceAt,hours,clock) === 'missed') return [];
        return [{slot,hours,campaign}];
      }));
      const next = await Promise.all(todo.map(async ({slot,hours,campaign}) => {
        const due = checkpointTime(campaign.referenceAt,hours);
        if (due > clock) return due;
        const counters = await readCheckCampaignCounters(item.account_id,campaign,token).catch(() => null);
        const captured = Date.now();
        if (!counters || checkpointStatus(campaign.referenceAt,hours,captured) !== 'due') return due;
        const {error} = await db.from(archive).upsert({check_id:item.id,slot,hours,sampled_at:new Date(captured).toISOString(),...counters},
          {onConflict:'check_id,slot,hours',ignoreDuplicates:true});
        if (error) return due;
        saved++;
        return null;
      }));
      const pending = next.filter((value): value is number => value !== null);
      const nextAt = pending.length ? new Date(Math.min(...pending)).toISOString() : null;
      const update = await db.from(journal).update({next_capture_at:nextAt})
        .eq('id',item.id).eq('revision',item.revision).eq('next_capture_at',item.next_capture_at);
      if (update.error) throw Error(unavailable);
    }));
  }
  return {checked:checks.length,saved};
}

export default async function handler(req: any,res: any) {
  const query = new URL(req.url || '/', 'https://dashboard.invalid').searchParams;
  const method = req.method || 'GET';
  const action = query.get('action') || 'journal';
  const account = query.get('account') ?? '';
  if (action === 'collect') {
    if (method !== 'GET' || !cronAuthorized(req.headers?.authorization)) return json(res,401,{error:'Unauthorized'});
    try {
      const db = await getSupabaseClient();
      if (!db) return json(res,503,{error:unavailable});
      return json(res,200,{success:true,...await collectDue(db)});
    } catch { return json(res,503,{error:unavailable}); }
  }
  const actor = await requireSession(req,res,true);
  if (!actor) return;
  if (!/^\d{1,19}$/.test(account)) return json(res,400,{error:'Выберите модель.'});
  try {
    if (action === 'campaigns' && method === 'GET') {
      const kind = query.get('kind');
      if (kind !== 'mass' && kind !== 'first') return json(res,400,{error:'Выберите вид рассылки.'});
      if (!await modelAccountExists(account)) return json(res,404,{error:'Модель отсутствует в OnlyMonster.'});
      const campaigns = await recentCheckCampaigns(account,kind,await modelCheckCampaignToken());
      return json(res,200,{success:true,campaigns});
    }
    if (action !== 'journal') return json(res,404,{error:'Действие недоступно.'});
    const db = await getSupabaseClient();
    if (!db) return json(res,503,{error:unavailable});
    if (method === 'GET') {
      const {data,error} = await db.from(journal).select(fields).eq('account_id',account).order('created_at',{ascending:false}).limit(75);
      if (error) return json(res,503,{error:unavailable});
      const snapshots = await snapshotsFor(db,data.map(row => row.id));
      return json(res,200,{success:true,checks:data,snapshots});
    }
    const input = readBody(req);
    if (method === 'POST') {
      const title = text(input.title,160), plan = text(input.plan,1500);
      if (!title || !plan) return json(res,400,{error:'Заполните название и план проверки.'});
      const source = input.sourceId;
      if (source != null) {
        if (typeof source !== 'string' || !uuid.test(source)) return json(res,400,{error:'Кейс недоступен.'});
        const {data,error} = await db.from(journal).select('id').eq('id',source).eq('status','completed').eq('outcome','promising').maybeSingle();
        if (error || !data) return json(res,400,{error:'Кейс недоступен.'});
      }
      if (!await modelAccountExists(account)) return json(res,404,{error:'Модель отсутствует в OnlyMonster.'});
      const id = typeof input.requestId === 'string' && uuid.test(input.requestId) ? input.requestId : null;
      if (!id) return json(res,400,{error:'Обновите форму проверки.'});
      const {data,error} = await db.from(journal).insert({id,account_id:account,title,plan,created_by:actor.id,source_id:source ?? null}).select(fields).single();
      if (error?.code === '23505') {
        const previous = await db.from(journal).select(fields).eq('id',id).eq('account_id',account).eq('created_by',actor.id).maybeSingle();
        if (!previous.error && previous.data) return json(res,200,{success:true,check:previous.data});
      }
      if (error) return json(res,503,{error:unavailable});
      return json(res,201,{success:true,check:data});
    }
    if (method === 'PATCH') {
      const {id,revision,status} = input;
      if (typeof id !== 'string' || !uuid.test(id) || !Number.isInteger(revision) || revision < 1
        || !['active','completed','stopped'].includes(status)) return json(res,400,{error:'Проверьте действие и состояние проверки.'});
      const existing = await db.from(journal).select(fields).eq('id',id).eq('account_id',account).maybeSingle();
      if (existing.error || !existing.data || existing.data.revision !== revision || !canMoveModelCheck(existing.data.status, status)) return json(res,409,{error:conflict});
      const now = Date.now();
      const changes: Record<string,unknown> = {status,revision:revision+1,updated_at:new Date(now).toISOString(),next_capture_at:null};
      if (status === 'active' && input.campaigns != null) {
        const {kind,control,test} = input.campaigns;
        if (!['mass','first'].includes(kind) || typeof control !== 'string' || typeof test !== 'string' || control === test) return json(res,400,{error:'Укажите две разные рассылки одного типа.'});
        const available = await recentCheckCampaigns(account,kind as CheckCampaignKind,await modelCheckCampaignToken());
        const left = available.find(row => row.id === control), right = available.find(row => row.id === test);
        if (!left || !right) return json(res,422,{error:'Рассылка больше не в списке недавних. Обновите список и повторите выбор.'});
        const times = [left,right].flatMap(campaign => checkpointHours.flatMap(hours =>
          checkpointStatus(campaign.referenceAt,hours,now) === 'missed' ? [] : [checkpointTime(campaign.referenceAt,hours)]));
        if (times.length === 0) return json(res,422,{error:'Для этих рассылок уже прошли обе контрольные точки. Выберите более свежие кампании.'});
        changes.campaigns = {control:left,test:right};
        changes.next_capture_at = new Date(Math.min(...times)).toISOString();
      } else if (status !== 'active') {
        const result = text(input.result,2000);
        if (!result || (status === 'completed' && !outcomes.includes(input.outcome))) return json(res,400,{error:'Запишите результат и выберите оценку.'});
        changes.result = result;
        changes.outcome = status === 'completed' ? input.outcome : null;
      }
      const written = await db.from(journal).update(changes).eq('id',id).eq('account_id',account).eq('revision',revision).select(fields).maybeSingle();
      if (written.error) return json(res,503,{error:unavailable});
      if (!written.data) return json(res,409,{error:conflict});
      return json(res,200,{success:true,check:written.data});
    }
    return json(res,405,{error:'Недоступный метод.'});
  } catch (reason) {
    const message = reason instanceof Error && /^(?:OnlyMonster|Основной ключ|Ключ OnlyMonster|Для этого отчёта)/.test(reason.message) ? reason.message : unavailable;
    return json(res,503,{error:message});
  }
}
