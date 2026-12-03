import { createHash } from 'node:crypto';
import { getOmToken, isPlaceholderToken } from './om-store.js';
import { getKyivDateStr, kyivWallTimeToUTC } from './shifts.js';
import { offsetShiftDate } from '../../operatorHistory.js';
import { modelFields, priceBands, type ModelAccount, type ModelOverview, type ModelPeriod, type ModelPortfolio, type ModelPriceReport, type ModelValues } from '../../modelMetrics.js';

type Account = ModelAccount & {platformId: string};
type Transaction = {id: string; amount: number | null; type: string; status: string; timestamp: string};
type Window = ModelPeriod & {start: string; end: string};
const kyivDay = new Intl.DateTimeFormat('en-CA', {timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit'});
const accountCache = new Map<string, {at: number; value: Account[]}>();
const reports = new Map<string, {at: number; value: ModelPortfolio | ModelPriceReport}>();
const flights = new Map<string, Promise<ModelPortfolio | ModelPriceReport>>();

function amount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function remember<T>(map: Map<string, {at: number; value: T}>, key: string, value: T) {
  map.set(key, {at: Date.now(), value});
  if (map.size > 64) map.delete(map.keys().next().value!);
}

async function onlyMonster(path: string, token: string, deadline: number) {
  const time = Math.min(9000, deadline - Date.now());
  if (time <= 0) throw Error('OnlyMonster не успел вернуть все данные.');
  const response = await fetch(`https://omapi.onlymonster.ai/api/v0/${path}`, {
    headers: {'x-om-auth-token': token}, signal: AbortSignal.timeout(time), redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) throw Error('API-ключ OnlyMonster не имеет доступа к этому отчёту.');
    if (response.status === 429) throw Error('OnlyMonster ограничил частоту запросов. Повторите позже.');
    throw Error(`OnlyMonster временно не вернул данные (HTTP ${response.status}).`);
  }
  return response.json();
}

const safeError = (reason: unknown) => reason instanceof Error && !['AbortError', 'TimeoutError', 'TypeError', 'SyntaxError'].includes(reason.name)
  ? reason.message : 'OnlyMonster временно не ответил. Повторите загрузку.';

export function modelWindows(today: string, days: 7 | 30): {current: Window; previous: Window} {
  const window = (startDate: string, exclusiveDate: string): Window => ({
    startDate, endDate: offsetShiftDate(exclusiveDate, -1), start: kyivWallTimeToUTC(startDate, 0), end: kyivWallTimeToUTC(exclusiveDate, 0),
  });
  const middle = offsetShiftDate(today, -days);
  return {current: window(middle, today), previous: window(offsetShiftDate(today, -days * 2), middle)};
}

async function loadAccounts(token: string, identity: string, deadline: number) {
  const cached = accountCache.get(identity);
  if (cached && Date.now() - cached.at < 300000) return cached.value;
  const accounts = new Map<string, Account>();
  let cursor: string | undefined;
  for (let page = 0; page < 4; page++) {
    const query = new URLSearchParams({limit: '1000'});
    if (cursor) query.set('cursor', cursor);
    const body = await onlyMonster(`accounts?${query}`, token, deadline);
    if (!Array.isArray(body?.accounts)) throw Error('OnlyMonster вернул неизвестный формат списка аккаунтов.');
    for (const row of body.accounts) {
      const id = String(row.id ?? ''), platformId = String(row.platform_account_id ?? '');
      if (row.platform !== 'onlyfans' || !/^\d{1,19}$/.test(id) || !platformId || platformId.length > 100 || accounts.has(platformId)) continue;
      const name = String(row.custom_label || row.name || row.username || `Анкета #${id}`).slice(0, 120);
      const avatar = typeof row.avatar === 'string' && /^https:\/\//.test(row.avatar) ? row.avatar : '';
      accounts.set(platformId, {id, platformId, name, avatar});
    }
    if (!body.nextCursor) break;
    if (typeof body.nextCursor !== 'string' || body.nextCursor === cursor || page === 3) throw Error('OnlyMonster не вернул полный список аккаунтов.');
    cursor = body.nextCursor;
  }
  const result = [...accounts.values()];
  remember(accountCache, identity, result);
  return result;
}

async function overview(account: Account, window: Window, token: string, deadline: number): Promise<ModelValues> {
  const to = new Date(Date.parse(window.end) - 1).toISOString();
  const query = new URLSearchParams({from: window.start, to, earnings_type: 'net', include_subscription_revenue: 'true'});
  const path = `platforms/onlyfans/accounts/${encodeURIComponent(account.platformId)}/overview-metrics?${query}`;
  const body = await onlyMonster(path, token, deadline);
  if (body?.earnings_type !== 'net' || amount(body.total_revenue) === null) throw Error('OnlyMonster не подтвердил выручку NET за этот период.');
  return Object.fromEntries(Object.keys(modelFields).map(field => [field, amount(body[field])])) as ModelValues;
}

async function portfolio(accounts: Account[], current: Window, previous: Window, token: string, deadline: number): Promise<ModelPortfolio> {
  const result: ModelOverview[] = [];
  for (let index = 0; index < accounts.length; index += 3) {
    const batch = await Promise.all(accounts.slice(index, index + 3).map(async account => {
      const {id, name, avatar} = account;
      const reports = await Promise.allSettled([overview(account, current, token, deadline), overview(account, previous, token, deadline)]);
      return {
        id, name, avatar,
        current: reports[0].status === 'fulfilled' ? reports[0].value : null,
        previous: reports[1].status === 'fulfilled' ? reports[1].value : null,
        error: reports[0].status === 'rejected' ? safeError(reports[0].reason) : reports[1].status === 'rejected' ? safeError(reports[1].reason) : undefined,
      };
    }));
    result.push(...batch);
    if (index + 3 < accounts.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 550));
  }
  return {success: true, accounts: result, current: modelPeriod(current), previous: modelPeriod(previous), generatedAt: new Date().toISOString()};
}

function modelPeriod({startDate, endDate}: Window): ModelPeriod { return {startDate, endDate}; }

export function summarizeModelTransactions(rows: Transaction[], current: Window, previous: Window) {
  const currentPrices = priceBands.map(() => ({count: 0, gross: 0}));
  const previousPrices = priceBands.map(() => ({count: 0, gross: 0}));
  const exact = new Map<number, {count: number; previous: number}>();
  const points = new Map<string, {date: string; gross: number; ppvGross: number}>();
  for (let day = current.startDate; day <= current.endDate; day = offsetShiftDate(day, 1)) points.set(day, {date: day, gross: 0, ppvGross: 0});
  const used = new Set<string>();
  const lower = Date.parse(previous.start), middle = Date.parse(current.start), upper = Date.parse(current.end);
  let pendingReturns = 0, unknownAmounts = 0;
  for (const tx of rows) {
    const timestamp = Date.parse(tx.timestamp);
    if (!Number.isFinite(timestamp) || timestamp < lower || timestamp >= upper || used.has(tx.id)) continue;
    used.add(tx.id);
    const isCurrent = timestamp >= middle;
    if (/refund|return|chargeback/i.test(tx.status)) { if (isCurrent) pendingReturns++; continue; }
    if (tx.amount === null || tx.amount < 0) { unknownAmounts++; continue; }
    const cents = Math.round(tx.amount * 100);
    const ppv = tx.type.trim().toLowerCase() === 'payment for message';
    if (isCurrent) {
      const point = points.get(kyivDay.format(timestamp));
      if (point) { point.gross += cents; if (ppv) point.ppvGross += cents; }
    }
    if (ppv && cents > 0) {
      const bucket = (isCurrent ? currentPrices : previousPrices)[priceBands.findIndex(band => cents < band.upper)];
      bucket.count++;
      bucket.gross += cents;
      const record = exact.get(cents) ?? {count: 0, previous: 0};
      record[isCurrent ? 'count' : 'previous']++;
      exact.set(cents, record);
    }
  }
  const dollars = (prices: typeof currentPrices) => prices.map(bucket => ({count: bucket.count, gross: bucket.gross / 100}));
  const exactPrices = [...exact.entries()].map(([cents, {count, previous}]) => ({price: cents / 100, count, previous, gross: cents * count / 100}))
    .sort((a, b) => b.count - a.count || b.previous - a.previous || a.price - b.price).slice(0, 15);
  return {currentPrices: dollars(currentPrices), previousPrices: dollars(previousPrices),
    days: [...points.values()].map(point => ({...point, gross: point.gross / 100, ppvGross: point.ppvGross / 100})), exactPrices, pendingReturns, unknownAmounts};
}

async function priceReport(account: Account, current: Window, previous: Window, token: string, deadline: number): Promise<ModelPriceReport> {
  const rows: Transaction[] = [];
  let cursor: string | undefined;
  let partial = false;
  for (let page = 0; page < 18; page++) {
    const query = new URLSearchParams({start: previous.start, end: current.end, limit: '1000'});
    if (cursor) query.set('cursor', cursor);
    try {
      const body = await onlyMonster(`platforms/onlyfans/accounts/${encodeURIComponent(account.platformId)}/transactions?${query}`, token, deadline);
      if (!Array.isArray(body?.items)) throw Error('OnlyMonster вернул неизвестный формат транзакций.');
      for (const tx of body.items) {
        if (typeof tx.id !== 'string' || typeof tx.timestamp !== 'string' || !Number.isFinite(Date.parse(tx.timestamp)) || typeof tx.type !== 'string' || typeof tx.status !== 'string') {
          partial = true;
          continue;
        }
        rows.push({id: tx.id, amount: amount(tx.amount), type: tx.type, status: tx.status, timestamp: tx.timestamp});
      }
      if (!body.cursor) break;
      if (typeof body.cursor !== 'string' || body.cursor === cursor || page === 17) { partial = true; break; }
      cursor = body.cursor;
    } catch (reason) {
      if (page === 0) throw reason;
      partial = true;
      break;
    }
  }
  return {success: true, current: modelPeriod(current), previous: modelPeriod(previous), ...summarizeModelTransactions(rows, current, previous),
    partial, generatedAt: new Date().toISOString()};
}

export async function modelMetrics(query: Record<string, unknown>, prices: boolean) {
  if (query.days !== '7' && query.days !== '30') return {status: 400, payload: {success: false, error: 'Выберите период 7 или 30 дней.'}};
  if (prices && (typeof query.account !== 'string' || !/^\d{1,19}$/.test(query.account))) return {status: 400, payload: {success: false, error: 'Выберите модель.'}};
  const today = getKyivDateStr();
  const {current, previous} = modelWindows(today, query.days === '7' ? 7 : 30);
  try {
    const token = await getOmToken();
    if (isPlaceholderToken(token)) return {status: 503, payload: {success: false, error: 'OnlyMonster не подключён.'}};
    const identity = createHash('sha256').update(token).digest('hex');
    const key = `${identity}:${today}:${query.days}:${prices ? query.account : 'portfolio'}`;
    const cached = reports.get(key);
    if (cached && Date.now() - cached.at < 120000) return {status: 200, payload: cached.value};
    const pending = flights.get(key);
    if (pending) return {status: 200, payload: await pending};
    const deadline = Date.now() + 42000;
    const accounts = await loadAccounts(token, identity, deadline);
    const shared = flights.get(key);
    if (shared) return {status: 200, payload: await shared};
    const account = prices ? accounts.find(row => row.id === query.account) : undefined;
    if (prices && !account) return {status: 404, payload: {success: false, error: 'Модель недоступна в OnlyMonster.'}};
    const task = account ? priceReport(account, current, previous, token, deadline) : portfolio(accounts, current, previous, token, deadline);
    flights.set(key, task);
    try {
      const payload = await task;
      if ('partial' in payload ? !payload.partial : payload.accounts.every(row => !row.error)) remember(reports, key, payload);
      return {status: 200, payload};
    } finally { flights.delete(key); }
  } catch (reason) {
    return {status: 502, payload: {success: false, error: safeError(reason)}};
  }
}
