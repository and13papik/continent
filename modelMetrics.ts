export const modelFields = {
  total_revenue: 'Выручка',
  ppv_revenue: 'Платные сообщения',
  subs_revenue: 'Подписки и продления',
  tips_revenue: 'Чаевые',
  post_revenue: 'Платные посты',
  spenders_count: 'Уникальные покупатели',
  new_fans_count: 'Новые подписчики',
  renewed_paid_fans_count: 'Продления подписок',
  spender_revenue_avg: 'Выручка на покупателя',
  transactions_count: 'Платежи',
  new_spenders_count: 'Покупатели среди новых подписчиков',
  new_fan_to_spender_conversion_percent: 'Конверсия новых подписчиков в покупку',
  new_fan_revenue_avg: 'Выручка на нового подписчика',
  new_fans_revenue: 'Выручка от новых подписчиков',
  existing_fans_revenue: 'Выручка от остальных подписчиков',
  spender_transactions_avg: 'Платежей на покупателя',
  tracking_links_fans_count: 'Подписки по трекинг-ссылкам',
  trial_links_fans_count: 'Подписки по пробным ссылкам',
} as const;
export type ModelField = keyof typeof modelFields;
export type ModelValues = Record<ModelField, number | null>;
export type ModelPeriod = {startDate: string; endDate: string};
export type ModelRange = {days: 7 | 30} | {month: string; baseline: string} | {toDate: true};
export type ModelAccount = {id: string; name: string; avatar: string};
export type ModelOverview = ModelAccount & {current: ModelValues | null; previous: ModelValues | null; error?: string};
export type ModelPortfolio = {success: true; accounts: ModelOverview[]; current: ModelPeriod; previous: ModelPeriod; generatedAt: string};
export const priceBands = [
  {label: 'До $10', upper: 1000},
  {label: '$10–19,99', upper: 2000},
  {label: '$20–39,99', upper: 4000},
  {label: '$40–69,99', upper: 7000},
  {label: 'От $70', upper: Infinity},
];
export type PriceBucket = {count: number; gross: number};
export type DailyModelSales = {date: string; gross: number; ppvGross: number};
export type ModelAudienceSales = {buyers: number; purchasesPerBuyer: number | null; repeatBuyerShare: number | null; topThreeGrossShare: number | null; firstPrices: {price: number; buyers: number}[]};
export type ModelPriceReport = {
  success: true; current: ModelPeriod; previous: ModelPeriod;
  currentPrices: PriceBucket[]; previousPrices: PriceBucket[];
  exactPrices: {price: number; count: number; previous: number; gross: number}[];
  days: DailyModelSales[]; previousDays: DailyModelSales[];
  audience: ModelAudienceSales | null; previousAudience: ModelAudienceSales | null;
  pendingReturns: number; unknownAmounts: number; partial: boolean; generatedAt: string;
};

export type CampaignCounts = {campaigns: number; sent: number; opened: number | null; purchased: number; gross: number};
export type CampaignPrice = {price: number; current: CampaignCounts | null; previous: CampaignCounts | null};
export type CampaignSource = {rows: CampaignPrice[]; partial: boolean; error?: string};
export type ModelCampaignReport = {success: true; current: ModelPeriod; previous: ModelPeriod; generatedAt: string; mass: CampaignSource; first: CampaignSource};
export type CampaignPeriod = 'current' | 'previous';
export type MassCampaignEntry = {key: string; price: number; counts: CampaignCounts; recalled?: boolean};
export type MassCampaignExclusion = {key: string; reason: 'free' | 'price' | 'delivery' | 'statistics'};
export type MassCampaignPage = {
  success: true; period: ModelPeriod; entries: MassCampaignEntry[]; excluded?: MassCampaignExclusion[];
  next: string | null; scanned: number; partial: boolean; error?: string; retryable?: boolean;
};

export function mergeCampaignCounts(base: CampaignCounts | null, added: CampaignCounts): CampaignCounts {
  if (!base) return added;
  return {
    campaigns: base.campaigns + added.campaigns, sent: base.sent + added.sent,
    opened: base.opened !== null && added.opened !== null ? base.opened + added.opened : null,
    purchased: base.purchased + added.purchased, gross: Math.round((base.gross + added.gross) * 100) / 100,
  };
}

export function sortCampaignPrices(rows: CampaignPrice[]) {
  return rows.sort((a, b) => (b.current?.sent ?? 0) - (a.current?.sent ?? 0) || a.price - b.price);
}

export function offsetModelMonth(month: string, count: number) {
  const date = new Date(`${month}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + count);
  return date.toISOString().slice(0, 7);
}

export function modelDayCount(period: ModelPeriod) {
  return Math.round((Date.parse(period.endDate) - Date.parse(period.startDate)) / 86400000) + 1;
}

export function modelNetChange(model: ModelOverview) {
  const current = model.current?.total_revenue, previous = model.previous?.total_revenue;
  return current == null || previous == null ? null : Math.round((current-previous)*100)/100;
}

export function summarizeModelPortfolio(report: ModelPortfolio) {
  const available = report.accounts.filter(row => row.current?.total_revenue != null);
  const comparable = available.filter(row => row.previous?.total_revenue != null);
  const net = available.length ? available.reduce((sum,row) => sum + row.current!.total_revenue!,0) : null;
  const matchedCurrent = comparable.reduce((sum,row) => sum + row.current!.total_revenue!,0);
  const matchedPrevious = comparable.reduce((sum,row) => sum + row.previous!.total_revenue!,0);
  const drops = comparable.filter(row => (modelNetChange(row) ?? 0)<0).sort((a,b) => modelNetChange(a)!-modelNetChange(b)!);
  return {
    net, available:available.length, compared:comparable.length, drops,
    daily:comparable.length ? matchedCurrent / modelDayCount(report.current) : null,
    previousDaily:comparable.length ? matchedPrevious / modelDayCount(report.previous) : null,
    delta:comparable.length ? matchedCurrent-matchedPrevious : null,
  };
}

type PpvInput = Pick<ModelPriceReport,'partial'|'unknownAmounts'|'currentPrices'|'previousPrices'|'audience'|'previousAudience'>;

function modelPpvDrivers(report: PpvInput) {
  if (report.partial || report.unknownAmounts > 0) return null;
  const totals = (rows: PriceBucket[], audience: ModelAudienceSales | null) => {
    const count = rows.reduce((sum,row) => sum+row.count,0);
    const gross = rows.reduce((sum,row) => sum+row.gross,0);
    return {count,gross,check:count ? gross/count : null,buyers:audience?.buyers ?? null,frequency:audience?.purchasesPerBuyer ?? null};
  };
  return {current:totals(report.currentPrices,report.audience),previous:totals(report.previousPrices,report.previousAudience)};
}

type PpvFactor = 'buyers' | 'frequency' | 'count' | 'check' | 'activity';

export function modelPpvContribution(report: PpvInput) {
  const data = modelPpvDrivers(report);
  if (!data) return null;
  const {current,previous} = data;
  const change = Math.round((current.gross-previous.gross)*100);
  const smallSample = Math.min(current.count,previous.count) < 10;
  if (current.check === null || previous.check === null) {
    const factors: {key:PpvFactor;amount:number}[] = change ? [{key:'activity',amount:change/100}] : [];
    return {...data,delta:change/100,factors,smallSample};
  }
  const completeAudience = (item: typeof current) => item.buyers !== null && item.buyers > 0 && item.frequency !== null
    && Math.abs(item.buyers*item.frequency-item.count) < 0.000001;
  const useAudience = completeAudience(current) && completeAudience(previous);
  const from = useAudience ? [previous.buyers!,previous.frequency!,previous.check] : [previous.count,previous.check];
  const to = useAudience ? [current.buyers!,current.frequency!,current.check] : [current.count,current.check];
  const names: PpvFactor[] = useAudience ? ['buyers','frequency','check'] : ['count','check'];
  // Average the marginal effects over all replacement orders so overlapping changes are shared.
  const orders = useAudience ? [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]] : [[0,1],[1,0]];
  const effects = names.map(() => 0);
  for (const order of orders) {
    const values = [...from];
    for (const index of order) {
      const before = values.reduce((total,value) => total*value,1);
      values[index] = to[index];
      effects[index] += (values.reduce((total,value) => total*value,1)-before)/orders.length;
    }
  }
  const cents = effects.map(value => Math.round(value*100));
  const largest = effects.reduce((best,value,index) => Math.abs(value)>Math.abs(effects[best]) ? index : best,0);
  cents[largest] += change-cents.reduce((total,value) => total+value,0);
  return {...data,delta:change/100,factors:names.map((key,i) => ({key,amount:cents[i]/100})),smallSample};
}

export function revenueChanges(current: ModelValues, previous: ModelValues) {
  const fields = ['ppv_revenue', 'subs_revenue', 'tips_revenue', 'post_revenue'] as const;
  const sources = fields.flatMap<{label: string; amount: number}>(field => {
    const now = current[field], before = previous[field];
    return now !== null && before !== null ? [{label: modelFields[field], amount: Math.round((now - before) * 100) / 100}] : [];
  });
  if (sources.length === fields.length && current.total_revenue !== null && previous.total_revenue !== null) {
    const remainder = current.total_revenue - previous.total_revenue - sources.reduce((sum, item) => sum + item.amount, 0);
    if (Math.abs(remainder) >= .01) sources.push({label: 'Прочая выручка', amount: Math.round(remainder * 100) / 100});
  }
  return sources.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
}

type Observation = {field: ModelField; check: string; change: number; current: number; previous: number};
export function modelObservations(current: ModelValues, previous: ModelValues): Observation[] {
  const checks: Partial<Record<ModelField, {floor: number; check: string}>> = {
    ppv_revenue: {floor: 20, check: 'Сверьте количество покупок и вклад ценовых диапазонов.'},
    subs_revenue: {floor: 20, check: 'Сверьте новые подписки, продления и изменения промо.'},
    tips_revenue: {floor: 20, check: 'Проверьте, какую долю дали крупные разовые чаевые.'},
    post_revenue: {floor: 20, check: 'Сверьте частоту публикаций, цены и покупки.'},
    spenders_count: {floor: 3, check: 'Сверьте входящий трафик и число новых подписчиков.'},
    new_fans_count: {floor: 3, check: 'Проверьте источники трафика и изменения промо.'},
    spender_revenue_avg: {floor: 5, check: 'Сверьте число покупателей и крупные платежи.'},
  };
  return (Object.keys(checks) as ModelField[]).flatMap(field => {
    const rule = checks[field]!;
    const before = previous[field], after = current[field];
    if (before === null || before <= 0 || after === null) return [];
    if (field === 'spender_revenue_avg' && Math.min(previous.spenders_count ?? 0, current.spenders_count ?? 0) < 10) return [];
    const change = (after - before) / before * 100;
    if (Math.abs(change) < 15 || Math.abs(after - before) < rule.floor) return [];
    return [{field, check: rule.check, change, current: after, previous: before}];
  }).sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, 4);
}
