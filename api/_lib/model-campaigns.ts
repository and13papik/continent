import { createHash } from 'node:crypto';
import { mergeCampaignCounts, sortCampaignPrices, type CampaignCounts, type CampaignSource, type MassCampaignExclusion, type MassCampaignPage, type ModelCampaignReport } from '../../modelMetrics.js';
import type { ModelWindow } from './model-metrics.js';

type ReadPage = (path: string) => Promise<unknown>;
type Kind = 'mass' | 'first';
type PageItem = {
  id?: unknown; status?: unknown; created_at?: unknown;
  message?: {price_gross?: unknown}; messages?: {step?: unknown; price_gross?: unknown}[];
  stats?: {sent_messages_count?: unknown; viewed_messages_count?: unknown; purchased_messages_count?: unknown; purchased_amount_gross?: unknown};
};
type CampaignSample = {price: number; counts: CampaignCounts};

function safeCount(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
function safeMoney(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) && value >= 0; }

export function readCampaignSample(item: PageItem, kind: Kind): CampaignSample | null | undefined {
  const isComplete = kind === 'mass' ? item.status === 'done' || item.status === 'unsent' : item.status === 'sent' || item.status === 'archived';
  if (!isComplete) return undefined;
  const price = kind === 'mass' ? item.message?.price_gross
    : Array.isArray(item.messages) ? item.messages.find(message => message?.step === 0)?.price_gross : undefined;
  const {sent_messages_count: sent, viewed_messages_count: opened, purchased_messages_count: purchased, purchased_amount_gross: gross} = item.stats ?? {};
  if (price === 0) return undefined;
  if (!safeMoney(price) || !safeCount(sent) || !safeCount(purchased) || !safeMoney(gross) || purchased > sent) return null;
  if (!sent) return undefined;
  return {price, counts:{campaigns:1, sent, opened: kind === 'mass' && safeCount(opened) && opened <= sent && opened >= purchased ? opened : null, purchased, gross}};
}

function massExclusion(item: PageItem): MassCampaignExclusion['reason'] {
  const {sent_messages_count: sent, purchased_messages_count: purchased, purchased_amount_gross: gross} = item.stats ?? {};
  const price = item.message?.price_gross;
  if ((item.status !== 'done' && item.status !== 'unsent') || sent === 0) return 'delivery';
  if (!safeMoney(price) || (price === 0 && ((safeCount(purchased) && purchased > 0) || (safeMoney(gross) && gross > 0)))) return 'price';
  if (!safeCount(sent) || !safeCount(purchased) || !safeMoney(gross) || purchased > sent) return 'statistics';
  return 'free';
}

function campaignRows(body: unknown) {
  const page = body as {items?: unknown; has_more?: unknown} | null;
  if (!Array.isArray(page?.items) || typeof page.has_more !== 'boolean') throw Error('OnlyMonster вернул неизвестный формат рассылок.');
  return {items:page.items as (PageItem | null)[], hasMore:page.has_more};
}

function historyRow(row: PageItem) {
  return !['scheduled', 'queued', 'sending'].includes(String(row.status));
}

function errorText(reason: unknown) {
  return reason instanceof Error && !['TimeoutError', 'AbortError', 'TypeError', 'SyntaxError'].includes(reason.name)
    ? reason.message : 'OnlyMonster временно не вернул статистику рассылок.';
}

export async function loadMassCampaignPage(account: string, window: ModelWindow, cursor: string, request: ReadPage): Promise<MassCampaignPage> {
  const base = {success:true as const, period:{startDate:window.startDate,endDate:window.endDate}};
  const path = `accounts/${encodeURIComponent(account)}/mass-messages`;
  const load = (limit: number) => request(`${path}?${new URLSearchParams({limit:String(limit), to:cursor})}`);
  try {
    let response: unknown;
    try { response = await load(25); } catch (reason) {
      if (!(reason instanceof Error) || reason.name !== 'TimeoutError') throw reason;
      response = await load(5);
    }
    const body = campaignRows(response);
    const start = Date.parse(window.start), end = Date.parse(window.end);
    let oldest = Infinity;
    let partial = false;
    let scanned = 0;
    const entries: MassCampaignPage['entries'] = [];
    const excluded: MassCampaignExclusion[] = [];
    for (const row of body.items) {
      if (!row || typeof row.id !== 'string' || typeof row.created_at !== 'string') { partial = true; continue; }
      if (!historyRow(row)) continue;
      const timestamp = Date.parse(row.created_at);
      if (!Number.isFinite(timestamp)) { partial = true; continue; }
      oldest = Math.min(oldest, timestamp);
      if (timestamp < start || timestamp >= end) continue;
      scanned++;
      const key = createHash('sha256').update(account).update(':').update(row.id).digest('base64url').slice(0,22);
      const sample = readCampaignSample(row,'mass');
      if (sample) {
        entries.push({key, price:Math.round(sample.price * 100) / 100, counts:sample.counts, recalled: row.status === 'unsent'});
      } else {
        excluded.push({key,reason:massExclusion(row)});
      }
    }
    if (!body.hasMore || oldest < start) return {...base,entries,excluded,scanned,partial,next:null};
    if (!Number.isFinite(oldest) || oldest >= Date.parse(cursor)) {
      return {...base,entries,excluded,scanned,partial:true,next:null,error:'OnlyMonster остановил выдачу истории на одной дате. Показаны полученные данные.'};
    }
    return {...base,entries,excluded,scanned,partial,next:new Date(oldest).toISOString()};
  } catch (reason) {
    const timeout = reason instanceof Error && reason.name === 'TimeoutError';
    const retryable = timeout || reason instanceof TypeError || (reason instanceof Error && /HTTP 5\d\d|частоту запросов/.test(reason.message));
    const error = timeout ? 'Эта часть истории не успела загрузиться. Можно продолжить с последней полученной страницы.' : errorText(reason);
    return {...base,entries:[],scanned:0,partial:true,error,next:retryable ? cursor : null,retryable};
  }
}

async function campaignSource(account: string, kind: Kind, current: ModelWindow, previous: ModelWindow, request: ReadPage): Promise<CampaignSource> {
  const grouped = new Map<number, {price: number; current: CampaignCounts | null; previous: CampaignCounts | null}>();
  const seen = new Set<string>();
  const lower = Date.parse(previous.start), previousEnd = Date.parse(previous.end);
  const middle = Date.parse(current.start), upper = Date.parse(current.end);
  let cursor = kind === 'mass' ? current.end : undefined;
  let pageSize = kind === 'mass' ? 25 : 100;
  const maxPages = kind === 'mass' ? 40 : 10;
  let partial = false;
  let error: string | undefined;
  const path = `accounts/${encodeURIComponent(account)}/${kind === 'mass' ? 'mass-messages' : 'priority-mass-message-campaigns'}`;
  for (let page = 0; page < maxPages; page++) {
    const query = new URLSearchParams({limit: String(pageSize)});
    if (kind === 'first') { query.set('offset', String(page * pageSize)); query.set('include_archived', 'true'); }
    if (cursor) query.set('to', cursor);
    try {
      const body = campaignRows(await request(`${path}?${query}`));
      let oldest = Infinity;
      for (const raw of body.items) {
        const row = raw as PageItem | null;
        if (!row || typeof row.id !== 'string' || typeof row.created_at !== 'string') { partial = true; continue; }
        const timestamp = Date.parse(row.created_at);
        if (!Number.isFinite(timestamp)) { partial = true; continue; }
        // The first page may put queued or currently sending campaigns before the dated history.
        if (historyRow(row)) oldest = Math.min(oldest, timestamp);
        if (timestamp < lower || timestamp >= upper || (timestamp >= previousEnd && timestamp < middle) || seen.has(row.id)) continue;
        seen.add(row.id);
        const sample = readCampaignSample(row, kind);
        if (sample === null) { partial = true; continue; }
        if (!sample) continue;
        const cents = Math.round(sample.price * 100);
        const record = grouped.get(cents) ?? {price: cents / 100, current: null, previous: null};
        const period = timestamp >= middle ? 'current' : 'previous';
        record[period] = mergeCampaignCounts(record[period], sample.counts);
        grouped.set(cents, record);
      }
      if (!body.hasMore || oldest < lower) break;
      if (!Number.isFinite(oldest) || page === maxPages - 1) { partial = true; break; }
      if (kind === 'mass') {
        const next = new Date(oldest).toISOString();
        if (next === cursor) { partial = true; break; }
        cursor = next;
      }
      await new Promise(resolve => setTimeout(resolve, 230));
    } catch (reason) {
      if (reason instanceof Error && reason.name === 'TimeoutError') {
        if (kind === 'mass' && pageSize > 5) {
          pageSize = 5;
          page--;
          continue;
        }
        partial = true;
        error = 'OnlyMonster не успел вернуть рассылки за выбранный период. Попробуйте загрузить отчёт ещё раз.';
        break;
      }
      partial = true;
      error = errorText(reason);
      break;
    }
  }
  return {rows: sortCampaignPrices([...grouped.values()]), partial, error};
}

export async function loadModelCampaigns(account: string, current: ModelWindow, previous: ModelWindow, request: ReadPage, firstOnly = false): Promise<ModelCampaignReport> {
  const [mass, first] = await Promise.all([
    firstOnly ? {rows:[],partial:false} : campaignSource(account, 'mass', current, previous, request),
    campaignSource(account, 'first', current, previous, request),
  ]);
  return {success: true, current: {startDate: current.startDate, endDate: current.endDate},
    previous: {startDate: previous.startDate, endDate: previous.endDate}, generatedAt: new Date().toISOString(), mass, first};
}
