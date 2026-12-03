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
} as const;
export type ModelField = keyof typeof modelFields;
export type ModelValues = Record<ModelField, number | null>;
export type ModelPeriod = {startDate: string; endDate: string};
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
export type ModelPriceReport = {
  success: true; current: ModelPeriod; previous: ModelPeriod;
  currentPrices: PriceBucket[]; previousPrices: PriceBucket[];
  exactPrices: {price: number; count: number; previous: number; gross: number}[];
  days: {date: string; gross: number; ppvGross: number}[];
  pendingReturns: number; unknownAmounts: number; partial: boolean; generatedAt: string;
};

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
