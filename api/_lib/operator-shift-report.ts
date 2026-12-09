import { getOmToken, isPlaceholderToken } from './om-store.js';
import { getShiftRangeForDate } from './shifts.js';
import { aggregateShiftOperators, attachModelMetrics, type MetricIdentity, type OperatorShiftReport } from '../../operatorShiftMetrics.js';
import type { RawMetric } from '../../shiftAnalysis.js';

const base = 'https://omapi.onlymonster.ai/api/v0';
const reports = new Map<string, { expires: number; report: OperatorShiftReport }>();
const flights = new Map<string, Promise<OperatorShiftReport>>();
let identities: { token: string; expires: number; members: MetricIdentity[]; accounts: MetricIdentity[]; warnings: string[] } | undefined;
const identityFlights = new Map<string, ReturnType<typeof loadIdentities>>();
export function validShiftSelection(date: unknown, shift: unknown): boolean {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))
    && new Date(date).toISOString().slice(0, 10) === date && /^[1-4]$/.test(String(shift));
}
const arrayBody = (body: any, names: string[]): RawMetric[] => {
  const rows = Array.isArray(body) ? body : names.map(key => body?.[key]).find(Array.isArray);
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw new Error('OnlyMonster вернул неизвестный формат данных.');
  return rows;
};
async function get(path: string, token: string, timeout = 10000) {
  const response = await fetch(`${base}/${path}`, { method: 'GET', headers: { 'x-om-auth-token': token }, signal: AbortSignal.timeout(timeout), redirect: 'error' });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(response.status === 401 || response.status === 403 ? 'OnlyMonster отклонил API-ключ. Проверьте подключение.' : response.status === 429 ? 'OnlyMonster ограничил частоту запросов. Повторите позже.' : `OnlyMonster недоступен (HTTP ${response.status}).`);
  }
  return response.json();
}
const avatar = (row: RawMetric) => {
  const value = row.avatar || row.avatar_url || row.photo || row.image;
  return typeof value === 'string' && /^https:\/\//.test(value) ? value : '';
};
async function getIdentities(token: string) {
  if (identities?.token === token && identities.expires > Date.now()) return identities;
  const pending = identityFlights.get(token);
  if (pending) return pending;
  const request = loadIdentities(token);
  identityFlights.set(token, request);
  try { return await request; } finally { identityFlights.delete(token); }
}

async function loadIdentities(token: string) {
  const warnings: string[] = [];
  const deadline = Date.now() + 15000;
  const [members, accounts] = await Promise.all([
    (async () => {
      const members: MetricIdentity[] = [];
      try {
        for (let page = 0; page < 10; page++) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) throw new Error('Время загрузки имён истекло.');
          const rows = arrayBody(await get(`members?limit=50&offset=${page * 50}`, token, Math.min(5000, remaining)), ['members','users','items','data']);
          members.push(...rows.map(row => ({ id: String(row.id ?? row.user_id ?? row.member_id ?? ''), name: String(row.custom_name || row.customName || row.custom_title || row.name || row.username || row.display_name || ''), avatar: avatar(row) })).filter(row => row.id));
          if (rows.length < 50) return members;
        }
        warnings.push('Не все имена операторов загружены; для остальных показан ID.');
      } catch { warnings.push('Имена операторов загружены не полностью; метрики показаны по доступным ID.'); }
      return members;
    })(),
    (async () => {
      try {
        const rows = arrayBody(await get('accounts', token), ['accounts','data','results','items']);
        return rows.map(row => ({
          id:String(row.id ?? row.account_id ?? ''),name:String(row.name || row.title || row.model_name || row.username || `Анкета #${row.id}`),avatar:avatar(row),
          platform:typeof row.platform === 'string' ? row.platform : undefined,
          platformAccountId:String(row.platform_account_id ?? ''),username:String(row.username ?? ''),label:String(row.custom_label ?? ''),
        })).filter(row=>row.id);
      } catch { warnings.push('Названия и фото анкет временно недоступны.'); return []; }
    })(),
  ]);
  identities = { token, expires: Date.now() + (warnings.length ? 30000 : 300000), members, accounts, warnings };
  return identities;
}

export async function loadOperatorShiftReport(date: string, shift: number, now = new Date(), providedToken?: string): Promise<OperatorShiftReport> {
  if (!validShiftSelection(date, shift)) throw new Error('Укажите корректные дату и смену.');
  const range = getShiftRangeForDate(date, shift as 1|2|3|4);
  const complete = Date.parse(range.end) <= now.getTime();
  const empty: OperatorShiftReport = {success:true,date,shiftIndex:shift,generatedAt:now.toISOString(),range,complete,partial:false,warnings:[],operators:[],accounts:[]};
  if (Date.parse(range.start) >= now.getTime()) return {...empty,warnings:['Эта смена ещё не началась.']};
  const token = providedToken ?? await getOmToken();
  if (isPlaceholderToken(token)) throw new Error('OnlyMonster не подключён: API-ключ не настроен.');
  const key = `${token}:${date}:${shift}:${complete}`, cached = reports.get(key);
  if (cached && cached.expires > now.getTime()) return cached.report;
  if (flights.has(key)) return flights.get(key)!;
  const task = (async () => {
    const end = complete ? range.end : now.toISOString();
    const metadata = getIdentities(token);
    const rows: RawMetric[] = [], warnings: string[] = [];
    const deadline = Date.now() + 30000;
    let partial = false;
    try {
      for (let page = 0; page < 20; page++) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('Не все страницы метрик успели загрузиться.');
        const query = new URLSearchParams({from:range.start,to:end,offset:String(page*100),limit:'100'});
        const items = arrayBody(await get(`users/metrics?${query}`,token,Math.min(10000,remaining)),['items','metrics','data','results']);
        rows.push(...items);
        if (items.length < 100) break;
        if (page === 19) { partial = true; warnings.push('Достигнут лимит страниц; показана часть метрик.'); }
      }
    } catch (error) {
      if (!rows.length) throw error;
      partial = true; warnings.push('Метрики загружены частично. Итоги неполные — повторите обновление.');
    }
    const {members,accounts,warnings:identityWarnings} = await metadata;
    const operators = aggregateShiftOperators(rows, members);
    if (complete && !partial) attachModelMetrics(operators, rows);
    const report: OperatorShiftReport = {...empty,range:{...range,end},partial,warnings:[...warnings,...identityWarnings],operators,accounts};
    reports.set(key,{expires:now.getTime()+30000,report});
    if(reports.size>32)reports.delete(reports.keys().next().value!);
    return report;
  })();
  flights.set(key,task);
  try { return await task; } finally { flights.delete(key); }
}
