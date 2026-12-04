import { getOmToken, isPlaceholderToken } from './om-store.js';
import { readOmCampaignKey } from './om-campaign-key.js';
import { onlyMonster } from './model-metrics.js';
import type { CheckCampaignKind, CheckCampaignRef, CheckSnapshot } from '../../modelChecks.js';

type CampaignRow = {
  id?: unknown; status?: unknown; created_at?: unknown; scheduled_at?: unknown;
  message?: {price_gross?:unknown}; messages?: {step?:unknown;price_gross?:unknown}[];
  stats?: {sent_messages_count?:unknown;viewed_messages_count?:unknown;purchased_messages_count?:unknown;purchased_amount_gross?:unknown};
};
type CampaignCounters = Pick<CheckSnapshot,'sent'|'opened'|'purchased'|'gross'>;
const usableCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647;
const usableMoney = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1e12;
const campaignId = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,87}$/;

function iso(value: unknown) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}

function campaignRows(value: unknown) {
  const body = value as {items?:unknown} | null;
  if (!Array.isArray(body?.items)) throw Error('OnlyMonster не вернул список кампаний.');
  return body.items as CampaignRow[];
}

function pathFor(account: string, kind: CheckCampaignKind) {
  return `accounts/${encodeURIComponent(account)}/${kind === 'mass' ? 'mass-messages' : 'priority-mass-message-campaigns'}`;
}

export async function modelCheckCampaignToken() {
  const token = await readOmCampaignKey() ?? await getOmToken();
  if (isPlaceholderToken(token)) throw Error('Ключ OnlyMonster для рассылок не подключён.');
  return token;
}

export function modelCheckCampaignRef(item: CampaignRow | null, kind: CheckCampaignKind, now: number): CheckCampaignRef | null {
  if (!item || typeof item.id !== 'string' || !campaignId.test(item.id)) return null;
  const hasSent = kind === 'mass' ? ['sending','done','unsent'].includes(String(item.status))
    : ['sending','sent','unsent','archived'].includes(String(item.status));
  if (!hasSent) return null;
  const createdAt = iso(item.created_at);
  if (!createdAt) return null;
  const referenceAt = iso(item.scheduled_at) ?? createdAt;
  if (Date.parse(referenceAt) > now) return null;
  const price = kind === 'mass' ? item.message?.price_gross
    : Array.isArray(item.messages) ? item.messages.find(row => row?.step === 0)?.price_gross : undefined;
  return {id:item.id,kind,createdAt,referenceAt,price:usableMoney(price) ? price : null};
}

export function modelCheckCounters(row: CampaignRow | null, kind: CheckCampaignKind): CampaignCounters | null {
  const sent = row?.stats?.sent_messages_count, purchased = row?.stats?.purchased_messages_count;
  const gross = row?.stats?.purchased_amount_gross, opened = row?.stats?.viewed_messages_count;
  if (!usableCount(sent) || !sent || !usableCount(purchased) || purchased > sent || !usableMoney(gross)) return null;
  return {sent,opened:kind === 'mass' && usableCount(opened) && opened >= purchased && opened <= sent ? opened : null,purchased,gross};
}

export async function recentCheckCampaigns(account: string,kind: CheckCampaignKind,token: string) {
  const deadline = Date.now()+27000;
  const query = new URLSearchParams({limit:kind === 'mass' ? '35' : '40'});
  if (kind === 'first') query.set('include_archived','true');
  const path = pathFor(account,kind);
  let response: unknown;
  try { response = await onlyMonster(`${path}?${query}`,token,deadline,13000); }
  catch (reason) {
    if (!(reason instanceof Error) || reason.name !== 'TimeoutError') throw reason;
    query.set('limit','10');
    response = await onlyMonster(`${path}?${query}`,token,deadline,13000);
  }
  const now = Date.now();
  return campaignRows(response).flatMap(row => {
    const ref = modelCheckCampaignRef(row,kind,now);
    return ref ? [ref] : [];
  });
}

export async function readCheckCampaignCounters(account: string, ref: CheckCampaignRef, token: string) {
  const path = pathFor(account,ref.kind);
  const deadline = Date.now()+15000;
  if (ref.kind === 'first') {
    const body = await onlyMonster(`${path}/${encodeURIComponent(ref.id)}`,token,deadline);
    return modelCheckCounters(body,ref.kind);
  }
  // The ordinary campaign detail omits statistics, so read the list near its creation date.
  const to = new Date(Date.parse(ref.createdAt)+1000).toISOString();
  const query = new URLSearchParams({limit:'30',to});
  const body = await onlyMonster(`${path}?${query}`,token,deadline,13000);
  return modelCheckCounters(campaignRows(body).find(row => row?.id === ref.id) ?? null,ref.kind);
}
