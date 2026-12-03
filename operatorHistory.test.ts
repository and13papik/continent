import { describe, expect, it } from 'vitest';
import { historyDates, historyFindings, summarizeHistory, type HistoryEntry } from './operatorHistory';
import { aggregateShiftOperators, attachModelMetrics, type OperatorHistoryValues } from './operatorShiftMetrics';

const values: OperatorHistoryValues = {earnings: 100, messages: 100, ppvSent: 10, ppvSold: 4, ppvGross: 40, tips: 10, replySeconds: 100, replySamples: 10};
const history = historyDates('2026-12-03', 7).map((date, index): HistoryEntry => ({
  date, status: 'ready', durationMinutes: 360, models: {m: 'Модель'},
  values: index < 7 ? values : {...values, earnings: 125, replySeconds: 160},
}));

describe('operator history', () => {
  it('uses consecutive calendar days across a month boundary and separates equal periods', () => {
    expect(historyDates('2026-12-03', 30)).toHaveLength(60);
    expect(history[0].date).toBe('2026-11-20');
    expect(history[7].date).toBe('2026-11-27');
    expect(history.at(-1)?.date).toBe('2026-12-03');
  });
  it('weights replies and PPV prices, excludes non-comparable durations and keeps unknown reply time', () => {
    const first = history[0];
    const report = summarizeHistory([
      first, {...first, values: {...values, replySeconds: 40, replySamples: 30, ppvSold: 1, ppvGross: 40}},
      {...first, durationMinutes: 420, values: {...values, earnings: 1000}},
      {...first, status: 'missing', values: undefined},
    ], '');
    expect(report.covered).toBe(2);
    expect(report.values[0].value).toBe(100);
    expect(report.values[2].value).toBe(55);
    expect(report.values[5].value).toBe(16);
    expect(summarizeHistory([{...first, values: {...values, replySamples: null}}], '').values[2]).toEqual({value: null, count: 1});
  });
  it('labels observations only with coverage, enough samples and the same model context', () => {
    expect(historyFindings(history, 7, '').map(({title}) => title)).toEqual(['Продажи за смену выросли', 'Ответы замедлились']);
    expect(historyFindings(history.map((entry, index) => index < 4 ? {...entry, status: 'missing', values: undefined} : entry), 7, '')).toEqual([]);
    expect(historyFindings(history.map((entry, index) => index === 4 ? {...entry, models: {other: 'Другая модель'}} : entry), 7, '')).toEqual([]);
  });
  it('does not attribute metrics to models when provider rows cover several accounts', () => {
    const base = {user_id: 1, messages_count: 12, paid_messages_count: 3, sold_messages_count: 1, sold_messages_price_sum: 20, sold_posts_price_sum: 0, tips_amount_sum: 10};
    const separated = [{...base, creator_id: 5}, {...base, creator_id: 6, messages_count: 20}];
    const report = aggregateShiftOperators(separated, []);
    attachModelMetrics(report, separated);
    expect(report[0].byModel?.['5'].messages).toBe(12);
    expect(report[0].byModel?.['6'].messages).toBe(20);
    const combined = [{...base, creator_ids: [5, 6]}];
    const fallback = aggregateShiftOperators(combined, []);
    attachModelMetrics(fallback, combined);
    expect(fallback[0].byModel).toBeUndefined();
  });
});
