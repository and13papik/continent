import type { OperatorHistoryValues } from './operatorShiftMetrics.js';

export const historyBatchSize = 4;
export type HistoryDays = 7 | 30;
export type HistoryModels = Record<string, string>;
export type HistoryEntry = {
  date: string;
  status: 'ready' | 'absent' | 'missing' | 'empty' | 'partial' | 'unavailable';
  capturedAt?: string;
  durationMinutes?: number;
  values?: OperatorHistoryValues;
  models?: HistoryModels;
  byModel?: Record<string, OperatorHistoryValues>;
};

export function offsetShiftDate(date: string, days: number) {
  return new Date(Date.parse(`${date}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

export function historyDates(through: string, days: HistoryDays) {
  return Array.from({length: days * 2}, (_, i) => offsetShiftDate(through, i + 1 - days * 2));
}

export const trendMetrics = [
  {key: 'earnings', label: 'Продажи / смену', unit: 'money'},
  {key: 'messages', label: 'Сообщения / смену', unit: 'count'},
  {key: 'replySeconds', label: 'Средний ответ', unit: 'seconds'},
  {key: 'ppvSent', label: 'Отправлено PPV / смену', unit: 'count'},
  {key: 'ppvSold', label: 'Продано PPV / смену', unit: 'count'},
  {key: 'ppvAverage', label: 'Средний проданный PPV · GROSS', unit: 'money'},
  {key: 'tips', label: 'Чаевые / смену · GROSS', unit: 'money'},
] as const;
export type TrendMetric = typeof trendMetrics[number];

export function historyValue(entry: HistoryEntry, model: string) {
  const values = model ? entry.byModel?.[model] : entry.values;
  if (!values || (values.replySeconds === null && [values.messages, values.ppvSent, values.ppvSold, values.earnings, values.tips].every(value => value === 0))) return undefined;
  return values;
}

export function trendPoint(values: OperatorHistoryValues | undefined, key: TrendMetric['key']) {
  if (!values) return null;
  if (key !== 'ppvAverage') return values[key];
  return values.ppvGross !== null && values.ppvSold !== null && values.ppvSold > 0 ? values.ppvGross / values.ppvSold : null;
}

export function summarizeHistory(entries: HistoryEntry[], model: string) {
  const rows = entries.flatMap(entry => {
    const values = entry.status === 'ready' && entry.durationMinutes === 360 ? historyValue(entry, model) : undefined;
    return values ? [values] : [];
  });
  const covered = entries.filter(entry => ['ready', 'absent'].includes(entry.status) && entry.durationMinutes === 360).length;
  const values = trendMetrics.map(metric => {
    const measured = rows.map(row => trendPoint(row, metric.key)).filter((value): value is number => value !== null);
    let value = measured.length ? measured.reduce((sum, number) => sum + number, 0) / measured.length : null;
    if (metric.key === 'replySeconds') {
      const replies = rows.filter(row => row.replySeconds !== null || (row.replySamples ?? 0) > 0);
      const count = replies.reduce((total, row) => total + (row.replySamples ?? 0), 0);
      value = count > 0 && replies.every(row => row.replySeconds !== null && row.replySamples !== null && row.replySamples > 0)
        ? replies.reduce((total, row) => total + row.replySeconds! * row.replySamples!, 0) / count : null;
    } else if (metric.key === 'ppvAverage') {
      const sold = rows.filter(row => row.ppvSold !== null && row.ppvSold > 0 && row.ppvGross !== null);
      const count = sold.reduce((total, row) => total + row.ppvSold!, 0);
      value = count ? sold.reduce((total, row) => total + row.ppvGross!, 0) / count : null;
    }
    return {value, count: measured.length};
  });
  return {covered, shifts: rows.length, values};
}

export function historyFindings(entries: HistoryEntry[], days: HistoryDays, model: string) {
  const comparable = entries.filter(entry => entry.durationMinutes === 360 && historyValue(entry, model));
  const modelSets = new Set(comparable.map(entry => Object.keys(entry.models ?? {}).sort().join(',')));
  if (!model && (modelSets.size !== 1 || modelSets.has(''))) return [];
  const previous = summarizeHistory(entries.slice(0, days), model);
  const current = summarizeHistory(entries.slice(days), model);
  if (Math.min(previous.covered, current.covered) < Math.ceil(days * .8)) return [];
  return trendMetrics.flatMap((metric, i) => {
    if (!['earnings', 'replySeconds', 'ppvSold'].includes(metric.key)) return [];
    const before = previous.values[i], after = current.values[i];
    if (before.value === null || after.value === null || before.value <= 0 || Math.min(before.count, after.count) < 3) return [];
    const ratio = (after.value - before.value) / before.value;
    const floor = metric.key === 'replySeconds' ? 30 : metric.key === 'earnings' ? 10 : 1;
    if (Math.abs(ratio) < .20 || Math.abs(after.value - before.value) < floor) return [];
    const positive = metric.key === 'replySeconds' ? ratio < 0 : ratio > 0;
    const title = metric.key === 'replySeconds' ? (positive ? 'Ответы ускорились' : 'Ответы замедлились')
      : metric.key === 'earnings' ? (positive ? 'Продажи за смену выросли' : 'Продажи за смену снизились')
        : (positive ? 'Продано больше PPV за смену' : 'Продано меньше PPV за смену');
    const action = metric.key === 'replySeconds' ? 'Проверьте нагрузку, входящие диалоги и передачу смены.'
      : metric.key === 'earnings' ? 'Сверьте трафик, цены и долю крупных разовых покупок.'
        : 'Сверьте число отправок, цены и время предложения.';
    return [{metric, positive, title, action, before, after}];
  });
}
