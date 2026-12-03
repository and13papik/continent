import type { CampaignCounts, CampaignSource, ModelCampaignReport } from '../../modelMetrics.js';
import type { ModelWindow } from './model-metrics.js';

type ReadPage = (path: string) => Promise<unknown>;
type Kind = 'mass' | 'first';
type PageItem = {
  id?: unknown; status?: unknown; created_at?: unknown;
  message?: {price_gross?: unknown}; messages?: {step?: unknown; price_gross?: unknown}[];
  stats?: {sent_messages_count?: unknown; viewed_messages_count?: unknown; purchased_messages_count?: unknown; purchased_amount_gross?: unknown};
};
type CampaignSample = {date: number; price: number; sent: number; opened: number | null; purchased: number; gross: number};

function safeCount(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
function safeMoney(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) && value >= 0; }

export function readCampaignSample(item: PageItem, kind: Kind, date: number): CampaignSample | null | undefined {
  const isComplete = kind === 'mass' ? item.status === 'done' : item.status === 'sent' || item.status === 'archived';
  if (!isComplete) return undefined;
  const price = kind === 'mass' ? item.message?.price_gross
    : Array.isArray(item.messages) ? item.messages.find(message => message?.step === 0)?.price_gross : undefined;
  const {sent_messages_count: sent, viewed_messages_count: opened, purchased_messages_count: purchased, purchased_amount_gross: gross} = item.stats ?? {};
  if (price === 0) return undefined;
  if (!safeMoney(price) || !safeCount(sent) || !safeCount(purchased) || !safeMoney(gross) || purchased > sent) return null;
  if (!sent) return undefined;
  return {date, price, sent, opened: kind === 'mass' && safeCount(opened) && opened <= sent && opened >= purchased ? opened : null, purchased, gross};
}

function addCount(base: CampaignCounts | null, sample: CampaignSample): CampaignCounts {
  if (!base) return {campaigns: 1, sent: sample.sent, opened: sample.opened, purchased: sample.purchased, gross: sample.gross};
  return {campaigns: base.campaigns + 1, sent: base.sent + sample.sent,
    opened: base.opened !== null && sample.opened !== null ? base.opened + sample.opened : null,
    purchased: base.purchased + sample.purchased, gross: Math.round((base.gross + sample.gross) * 100) / 100};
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
      const body = await request(`${path}?${query}`) as {items?: unknown; has_more?: unknown};
      if (!Array.isArray(body?.items) || typeof body.has_more !== 'boolean') throw Error('OnlyMonster вернул неизвестный формат рассылок.');
      let oldest = Infinity;
      for (const raw of body.items) {
        const row = raw as PageItem | null;
        if (!row || typeof row.id !== 'string' || typeof row.created_at !== 'string') { partial = true; continue; }
        const timestamp = Date.parse(row.created_at);
        if (!Number.isFinite(timestamp)) { partial = true; continue; }
        // The first page may put queued or currently sending campaigns before the dated history.
        const inHistory = !['scheduled', 'queued', 'sending'].includes(String(row.status));
        if (inHistory) oldest = Math.min(oldest, timestamp);
        if (timestamp < lower || timestamp >= upper || (timestamp >= previousEnd && timestamp < middle) || seen.has(row.id)) continue;
        seen.add(row.id);
        const sample = readCampaignSample(row, kind, timestamp);
        if (sample === null) { partial = true; continue; }
        if (!sample) continue;
        const cents = Math.round(sample.price * 100);
        const record = grouped.get(cents) ?? {price: cents / 100, current: null, previous: null};
        const period = timestamp >= middle ? 'current' : 'previous';
        record[period] = addCount(record[period], sample);
        grouped.set(cents, record);
      }
      if (!body.has_more || oldest < lower) break;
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
      error = reason instanceof Error && !['TimeoutError', 'AbortError', 'TypeError', 'SyntaxError'].includes(reason.name)
        ? reason.message : 'OnlyMonster временно не вернул статистику рассылок.';
      break;
    }
  }
  return {rows: [...grouped.values()].sort((a, b) => (b.current?.sent ?? 0) - (a.current?.sent ?? 0) || a.price - b.price), partial, error};
}

export async function loadModelCampaigns(account: string, current: ModelWindow, previous: ModelWindow, request: ReadPage): Promise<ModelCampaignReport> {
  const [mass, first] = await Promise.all([
    campaignSource(account, 'mass', current, previous, request),
    campaignSource(account, 'first', current, previous, request),
  ]);
  return {success: true, current: {startDate: current.startDate, endDate: current.endDate},
    previous: {startDate: previous.startDate, endDate: previous.endDate}, generatedAt: new Date().toISOString(), mass, first};
}
