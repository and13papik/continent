import { createHash } from 'node:crypto';
import { getOmToken, isPlaceholderToken } from './om-store.js';
import { readOmCampaignKey } from './om-campaign-key.js';
import { getKyivDateStr, kyivWallTimeToUTC } from './shifts.js';
import { offsetShiftDate } from '../../operatorHistory.js';
import { modelFields, offsetModelMonth, priceBands, type DailyModelSales, type ModelAccount, type ModelAudienceSales, type ModelCampaignReport, type ModelOverview, type ModelPeriod, type ModelPortfolio, type ModelPriceReport, type ModelValues } from '../../modelMetrics.js';
import { loadMassCampaignPage, loadModelCampaigns } from './model-campaigns.js';
import { attentionHistoryWeeks, attentionRecentDays, evaluateModelAttention, type ModelAttentionReport } from '../../modelAttention.js';

type Account = ModelAccount & {platformId: string};
type Transaction = {id: string; amount: number | null; type: string; status: string; timestamp: string; fanId?: string};
type ModelReport = ModelPortfolio | ModelPriceReport | ModelCampaignReport;
export type ModelWindow = ModelPeriod & {start: string; end: string};
const kyivDay = new Intl.DateTimeFormat('en-CA', {timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit'});
const accountCache = new Map<string, {at: number; value: Account[]}>();
const reports = new Map<string, {at: number; value: ModelReport}>();
const flights = new Map<string, Promise<ModelReport>>();
const attentionReports = new Map<string, {at:number;value:ModelAttentionReport}>();
const attentionFlights = new Map<string, Promise<ModelAttentionReport>>();

function amount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function remember<T>(map: Map<string, {at: number; value: T}>, key: string, value: T) {
  map.set(key, {at: Date.now(), value});
  if (map.size > 64) map.delete(map.keys().next().value!);
}

export async function onlyMonster(path: string, token: string, deadline: number, timeout = 9000) {
  const time = Math.min(timeout, deadline - Date.now());
  if (time <= 0) throw Error('OnlyMonster не успел вернуть все данные.');
  const response = await fetch(`https://omapi.onlymonster.ai/api/v0/${path}`, {
    headers: {'x-om-auth-token': token}, signal: AbortSignal.timeout(time), redirect: 'error',
  });
  if (!response.ok) {
    const campaignScope = /\/priority-mass-message-campaigns[?/]/.test(path) ? 'priority_mass_messages.view'
      : /\/mass-messages[?/]/.test(path) ? 'mass_messages.view' : '';
    if (response.status === 403 && campaignScope) {
      const body = await response.json().catch(() => null);
      if (body?.code === 'API_KEY_PERMISSION_DENIED') throw Error(`Для этого отчёта выдай ключу OnlyMonster право ${campaignScope}.`);
      throw Error(`OnlyMonster отклонил запрос (403). Проверь право ${campaignScope} и доступ ключа к этому аккаунту.`);
    }
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) throw Error('API-ключ OnlyMonster не имеет доступа к этому отчёту.');
    if (response.status === 429) throw Error('OnlyMonster ограничил частоту запросов. Повторите позже.');
    throw Error(`OnlyMonster временно не вернул данные (HTTP ${response.status}).`);
  }
  return response.json();
}

const safeError = (reason: unknown) => reason instanceof Error && !['AbortError', 'TimeoutError', 'TypeError', 'SyntaxError'].includes(reason.name)
  ? reason.message : 'OnlyMonster временно не ответил. Повторите загрузку.';

function makeWindow(startDate: string, exclusiveDate: string): ModelWindow {
  return {
    startDate, endDate: offsetShiftDate(exclusiveDate, -1), start: kyivWallTimeToUTC(startDate, 0), end: kyivWallTimeToUTC(exclusiveDate, 0),
  };
}

export function modelWindows(today: string, days: 7 | 30): {current: ModelWindow; previous: ModelWindow} {
  const middle = offsetShiftDate(today, -days);
  return {current: makeWindow(middle, today), previous: makeWindow(offsetShiftDate(today, -days * 2), middle)};
}

export function modelMonthWindows(today: string, month: unknown, baseline: unknown) {
  const isMonth = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && value >= '2016-02';
  if (!isMonth(month) || !isMonth(baseline) || baseline >= month || month >= today.slice(0, 7)) return null;
  return {
    current: makeWindow(`${month}-01`, `${offsetModelMonth(month, 1)}-01`),
    previous: makeWindow(`${baseline}-01`, `${offsetModelMonth(baseline, 1)}-01`),
  };
}

export function modelMonthToDateWindows(today: string) {
  const month = today.slice(0,7);
  const currentStart = `${month}-01`;
  const previousStart = `${offsetModelMonth(month,-1)}-01`;
  const previousDays = (Date.parse(currentStart)-Date.parse(previousStart))/86400000;
  const days = Math.min(Number(today.slice(8))-1,previousDays);
  if (days < 1) return null;
  return {
    current:makeWindow(currentStart,offsetShiftDate(currentStart,days)),
    previous:makeWindow(previousStart,offsetShiftDate(previousStart,days)),
  };
}

export async function modelAccountExists(id: string) {
  const token = await getOmToken();
  if (isPlaceholderToken(token)) throw Error('Основной ключ OnlyMonster не подключён.');
  const identity = createHash('sha256').update(token).digest('hex');
  return (await loadAccounts(token,identity,Date.now()+10000)).some(account => account.id === id);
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

export async function validateOmCampaignKey(token: string) {
  const accountToken = await getOmToken();
  if (isPlaceholderToken(accountToken)) throw Error('Основной ключ OnlyMonster не подключён.');
  const identity = createHash('sha256').update(accountToken).digest('hex');
  const deadline = Date.now() + 18000;
  const [account] = await loadAccounts(accountToken, identity, deadline);
  if (!account) throw Error('Для проверки нужен хотя бы один подключённый аккаунт OnlyFans.');
  const prefix = `accounts/${encodeURIComponent(account.id)}`;
  const results = await Promise.allSettled([
    onlyMonster(`${prefix}/mass-messages?limit=1`, token, deadline),
    onlyMonster(`${prefix}/priority-mass-message-campaigns?limit=1`, token, deadline),
  ]);
  const errors = [...new Set(results.flatMap(result => result.status === 'rejected' ? [safeError(result.reason)]
    : Array.isArray(result.value?.items) && typeof result.value.has_more === 'boolean' ? [] : ['OnlyMonster не подтвердил доступ к отчёту рассылок.']))];
  if (errors.length) throw Error(errors.join(' '));
}

async function overview(account: Account, window: ModelWindow, token: string, deadline: number): Promise<ModelValues> {
  const to = new Date(Date.parse(window.end) - 1).toISOString();
  const query = new URLSearchParams({from: window.start, to, earnings_type: 'net', include_subscription_revenue: 'true'});
  const path = `platforms/onlyfans/accounts/${encodeURIComponent(account.platformId)}/overview-metrics?${query}`;
  const body = await onlyMonster(path, token, deadline);
  if (body?.earnings_type !== 'net' || amount(body.total_revenue) === null) throw Error('OnlyMonster не подтвердил выручку NET за этот период.');
  return Object.fromEntries(Object.keys(modelFields).map(field => [field, amount(body[field])])) as ModelValues;
}

async function portfolio(accounts: Account[], current: ModelWindow, previous: ModelWindow, token: string, deadline: number): Promise<ModelPortfolio> {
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

function modelPeriod({startDate, endDate}: ModelWindow): ModelPeriod { return {startDate, endDate}; }

export function summarizeModelTransactions(rows: Transaction[], current: ModelWindow, previous: ModelWindow) {
  const currentPrices = priceBands.map(() => ({count: 0, gross: 0}));
  const previousPrices = priceBands.map(() => ({count: 0, gross: 0}));
  const exact = new Map<number, {count: number; previous: number}>();
  const dayMap = (window: ModelWindow) => {
    const points = new Map<string, DailyModelSales>();
    for (let day = window.startDate; day <= window.endDate; day = offsetShiftDate(day, 1)) points.set(day, {date: day, gross: 0, ppvGross: 0});
    return points;
  };
  const points = dayMap(current), oldPoints = dayMap(previous);
  const fans = new Map<string, FanPurchases>(), oldFans = new Map<string, FanPurchases>();
  let unlinked = 0, oldUnlinked = 0;
  const used = new Set<string>();
  const lower = Date.parse(previous.start), previousEnd = Date.parse(previous.end);
  const middle = Date.parse(current.start), upper = Date.parse(current.end);
  let pendingReturns = 0, unknownAmounts = 0;
  for (const tx of rows) {
    const timestamp = Date.parse(tx.timestamp);
    if (!Number.isFinite(timestamp) || timestamp < lower || timestamp >= upper || (timestamp >= previousEnd && timestamp < middle) || used.has(tx.id)) continue;
    used.add(tx.id);
    const isCurrent = timestamp >= middle;
    if (/refund|return|chargeback/i.test(tx.status)) { if (isCurrent) pendingReturns++; continue; }
    const ppv = tx.type.trim().toLowerCase() === 'payment for message';
    if (tx.amount === null || tx.amount < 0) {
      unknownAmounts++;
      if (ppv) { if (isCurrent) unlinked++; else oldUnlinked++; }
      continue;
    }
    const cents = Math.round(tx.amount * 100);
    const point = (isCurrent ? points : oldPoints).get(kyivDay.format(timestamp));
    if (point) { point.gross += cents; if (ppv) point.ppvGross += cents; }
    if (ppv && cents > 0) {
      const bucket = (isCurrent ? currentPrices : previousPrices)[priceBands.findIndex(band => cents < band.upper)];
      bucket.count++;
      bucket.gross += cents;
      const record = exact.get(cents) ?? {count: 0, previous: 0};
      record[isCurrent ? 'count' : 'previous']++;
      exact.set(cents, record);
      if (!tx.fanId) { if (isCurrent) unlinked++; else oldUnlinked++; continue; }
      const cohort = isCurrent ? fans : oldFans;
      const fan = cohort.get(tx.fanId) ?? {count: 0, gross: 0, first: cents, time: timestamp, id: tx.id};
      fan.count++;
      fan.gross += cents;
      if (timestamp < fan.time || (timestamp === fan.time && tx.id < fan.id)) Object.assign(fan, {first: cents, time: timestamp, id: tx.id});
      cohort.set(tx.fanId, fan);
    }
  }
  const dollars = (prices: typeof currentPrices) => prices.map(bucket => ({count: bucket.count, gross: bucket.gross / 100}));
  const exactPrices = [...exact.entries()].map(([cents, {count, previous}]) => ({price: cents / 100, count, previous, gross: cents * count / 100}))
    .sort((a, b) => b.count - a.count || b.previous - a.previous || a.price - b.price).slice(0, 15);
  const daily = (series: Map<string, DailyModelSales>) => [...series.values()].map(point => ({...point, gross: point.gross / 100, ppvGross: point.ppvGross / 100}));
  return {currentPrices: dollars(currentPrices), previousPrices: dollars(previousPrices),
    days: daily(points), previousDays: daily(oldPoints), audience: unlinked ? null : summarizeFans(fans), previousAudience: oldUnlinked ? null : summarizeFans(oldFans), exactPrices, pendingReturns, unknownAmounts};
}

type FanPurchases = {count: number; gross: number; first: number; time: number; id: string};

function summarizeFans(cohort: Map<string, FanPurchases>): ModelAudienceSales {
  const fans = [...cohort.values()];
  const first = new Map<number, number>();
  for (const fan of fans) first.set(fan.first, (first.get(fan.first) ?? 0) + 1);
  const gross = fans.reduce((sum, fan) => sum + fan.gross, 0);
  const top = fans.map(fan => fan.gross).sort((a, b) => b - a).slice(0, 3).reduce((sum, value) => sum + value, 0);
  return {
    buyers: fans.length,
    purchasesPerBuyer: fans.length ? fans.reduce((sum, fan) => sum + fan.count, 0) / fans.length : null,
    repeatBuyerShare: fans.length ? fans.filter(fan => fan.count > 1).length / fans.length * 100 : null,
    topThreeGrossShare: gross > 0 ? top / gross * 100 : null,
    firstPrices: [...first.entries()].map(([cents, buyers]) => ({price: cents / 100, buyers})).sort((a, b) => b.buyers - a.buyers || a.price - b.price).slice(0, 10),
  };
}

async function transactionPages(account: Account, start: string, end: string, token: string, deadline: number) {
  const rows: Transaction[] = [];
  let cursor: string | undefined;
  let partial = false;
  for (let page = 0; page < 18; page++) {
    const query = new URLSearchParams({start, end, limit: '1000'});
    if (cursor) query.set('cursor', cursor);
    try {
      const body = await onlyMonster(`platforms/onlyfans/accounts/${encodeURIComponent(account.platformId)}/transactions?${query}`, token, deadline);
      if (!Array.isArray(body?.items)) throw Error('OnlyMonster вернул неизвестный формат транзакций.');
      for (const tx of body.items) {
        if (typeof tx.id !== 'string' || typeof tx.timestamp !== 'string' || !Number.isFinite(Date.parse(tx.timestamp)) || typeof tx.type !== 'string' || typeof tx.status !== 'string') {
          partial = true;
          continue;
        }
        rows.push({id: tx.id, amount: amount(tx.amount), type: tx.type, status: tx.status, timestamp: tx.timestamp,
          fanId: typeof tx.fan?.id === 'string' && tx.fan.id ? tx.fan.id : undefined});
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
  return {rows, partial};
}

async function priceReport(account: Account, current: ModelWindow, previous: ModelWindow, token: string, deadline: number): Promise<ModelPriceReport> {
  const parts = current.start === previous.end ? [await transactionPages(account, previous.start, current.end, token, deadline)] : await Promise.all([
    transactionPages(account, current.start, current.end, token, deadline), transactionPages(account, previous.start, previous.end, token, deadline),
  ]);
  const partial = parts.some(part => part.partial);
  const summary = summarizeModelTransactions(parts.flatMap(part => part.rows), current, previous);
  return {success: true, current: modelPeriod(current), previous: modelPeriod(previous), ...summary,
    audience: partial ? null : summary.audience, previousAudience: partial ? null : summary.previousAudience,
    partial, generatedAt: new Date().toISOString()};
}

async function buildAttention(today: string, token: string, identity: string): Promise<ModelAttentionReport> {
  const deadline = Date.now()+38000;
  const accounts = await loadAccounts(token,identity,deadline);
  const middle = offsetShiftDate(today,-attentionRecentDays);
  const current = makeWindow(middle,today);
  const previous = makeWindow(offsetShiftDate(middle,-attentionHistoryWeeks*7),middle);
  const signals: ModelAttentionReport['signals'] = [];
  let checked = 0, compared = 0;
  for (let index=0; index<accounts.length && Date.now()<deadline; index+=3) {
    const settled = await Promise.allSettled(accounts.slice(index,index+3).map(async account => {
      const report = await priceReport(account,current,previous,token,deadline);
      if (report.partial || report.unknownAmounts > 0) return null;
      return evaluateModelAttention({id:account.id,name:account.name,avatar:account.avatar},[...report.previousDays,...report.days],today);
    }));
    for (const result of settled) {
      if (result.status !== 'fulfilled' || !result.value) continue;
      checked++;
      if (result.value.compared) compared++;
      if (result.value.signal) signals.push(result.value.signal);
    }
    if (index+3<accounts.length && Date.now()<deadline) await new Promise(resolve => setTimeout(resolve,300));
  }
  return {success:true,checked,compared,total:accounts.length,period:modelPeriod(current),generatedAt:new Date().toISOString(),
    signals:signals.sort((a,b) => Math.abs(b.impact)-Math.abs(a.impact)).slice(0,3)};
}

export async function modelAttention() {
  try {
    const token = await getOmToken();
    if (isPlaceholderToken(token)) return {status:503,payload:{success:false,error:'OnlyMonster не подключён.'}};
    const identity = createHash('sha256').update(token).digest('hex');
    const today = getKyivDateStr();
    const key = `${identity}:${today}`;
    const cached = attentionReports.get(key);
    if (cached && Date.now()-cached.at < (cached.value.checked === cached.value.total ? 15*60000 : 45000)) {
      return {status:200,payload:cached.value};
    }
    const pending = attentionFlights.get(key);
    if (pending) return {status:200,payload:await pending};
    const task = buildAttention(today,token,identity);
    attentionFlights.set(key,task);
    try {
      const payload = await task;
      remember(attentionReports,key,payload);
      return {status:200,payload};
    } finally { attentionFlights.delete(key); }
  } catch (reason) {
    return {status:502,payload:{success:false,error:safeError(reason)}};
  }
}

export async function modelMetrics(query: Record<string, unknown>, resource: string) {
  const detail = resource !== 'model-metrics';
  if (detail && (typeof query.account !== 'string' || !/^\d{1,19}$/.test(query.account))) return {status: 400, payload: {success: false, error: 'Выберите модель.'}};
  const today = getKyivDateStr();
  const windows = query.mtd === '1' ? modelMonthToDateWindows(today)
    : query.month !== undefined || query.baseline !== undefined ? modelMonthWindows(today, query.month, query.baseline)
    : query.days === '7' || query.days === '30' ? modelWindows(today, Number(query.days) as 7 | 30) : null;
  if (!windows) return {status: 400, payload: {success: false, error: query.mtd === '1' ? 'В этом месяце пока нет завершённых дней.' : 'Выберите 7 или 30 дней либо два завершённых месяца, сначала более поздний.'}};
  const {current, previous} = windows;
  const campaignView = resource === 'model-campaigns' ? query.campaignView : undefined;
  const window = campaignView === 'current-mass' ? current : campaignView === 'previous-mass' ? previous : null;
  let cursor = window?.end;
  if (window && query.cursor !== undefined) {
    const raw = query.cursor;
    if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw)
      || !Number.isFinite(Date.parse(raw)) || raw < window.start || raw > window.end) {
      return {status:400,payload:{success:false,error:'Отчётный период обновился. Загрузите рассылки заново.'}};
    }
    cursor = raw;
  }
  try {
    const token = await getOmToken();
    if (isPlaceholderToken(token)) return {status: 503, payload: {success: false, error: 'OnlyMonster не подключён.'}};
    const identity = createHash('sha256').update(token).digest('hex');
    const campaignKey = resource === 'model-campaigns' ? await readOmCampaignKey() : null;
    const campaignIdentity = campaignKey ? createHash('sha256').update(campaignKey).digest('hex') : '';
    const key = `${identity}:${current.startDate}:${current.endDate}:${previous.startDate}:${previous.endDate}:${resource}:${detail ? query.account : ''}:${campaignIdentity}:${campaignView === 'first' ? 'first' : ''}`;
    const cached = window ? undefined : reports.get(key);
    if (cached && Date.now() - cached.at < 120000) return {status: 200, payload: cached.value};
    const pending = window ? undefined : flights.get(key);
    if (pending) return {status: 200, payload: await pending};
    const deadline = Date.now() + 42000;
    const accounts = await loadAccounts(token, identity, deadline);
    const shared = window ? undefined : flights.get(key);
    if (shared) return {status: 200, payload: await shared};
    const account = detail ? accounts.find(row => row.id === query.account) : undefined;
    if (detail && !account) return {status: 404, payload: {success: false, error: 'Модель недоступна в OnlyMonster.'}};
    if (account && window && cursor) {
      const request = (path: string) => onlyMonster(path, campaignKey ?? token, deadline, 20000);
      return {status:200,payload:await loadMassCampaignPage(account.id, window, cursor, request)};
    }
    const task = !account ? portfolio(accounts, current, previous, token, deadline)
      : resource === 'model-campaigns' ? loadModelCampaigns(account.id, current, previous, path => onlyMonster(path, campaignKey ?? token, deadline, path.includes('/mass-messages?') ? 14000 : 9000), campaignView === 'first')
        : priceReport(account, current, previous, token, deadline);
    flights.set(key, task);
    try {
      const payload = await task;
      const full = 'accounts' in payload ? payload.accounts.every(row => !row.error)
        : 'mass' in payload ? !payload.mass.partial && !payload.first.partial : !payload.partial;
      if (full) remember(reports, key, payload);
      return {status: 200, payload};
    } finally { flights.delete(key); }
  } catch (reason) {
    return {status: 502, payload: {success: false, error: safeError(reason)}};
  }
}
