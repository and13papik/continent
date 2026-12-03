import { createHash } from 'node:crypto';
import { getOmToken, isPlaceholderToken } from './om-store.js';
import { getSupabaseClient } from './supabase.js';
import { getKyivDateStr, getShiftRangeForDate } from './shifts.js';
import { loadOperatorShiftReport, validShiftSelection } from './operator-shift-report.js';
import { historyBatchSize, historyDates, type HistoryEntry, type HistoryModels } from '../../operatorHistory.js';
import { operatorHistoryValues, type OperatorHistoryValues, type OperatorShiftReport } from '../../operatorShiftMetrics.js';

type Snapshot = {
  durationMinutes: number;
  operators: {id: string; models: HistoryModels; values: OperatorHistoryValues; byModel?: Record<string, OperatorHistoryValues>}[];
};
type Saved = {shift_date: string; captured_at: string; payload: Snapshot};

function snapshot(report: OperatorShiftReport): Snapshot {
  const names = new Map(report.accounts.map(account => [account.id, account.name]));
  return {
    durationMinutes: (Date.parse(report.range.end) - Date.parse(report.range.start)) / 60000,
    operators: report.operators.map(operator => ({
      id: operator.user_id,
      models: Object.fromEntries(operator.creator_ids.map(id => [id, names.get(id) || `Анкета #${id}`])),
      values: operatorHistoryValues(operator),
      byModel: operator.byModel,
    })),
  };
}

function project(saved: Saved, operator: string): HistoryEntry {
  const found = saved.payload.operators.find(row => row.id === operator);
  return {
    date: saved.shift_date, capturedAt: saved.captured_at, durationMinutes: saved.payload.durationMinutes,
    status: found ? 'ready' : 'absent', values: found?.values, models: found?.models, byModel: found?.byModel,
  };
}

export async function operatorShiftHistory(method: string, query: Record<string, unknown>, body: Record<string, unknown>) {
  const {date, shift: rawShift, days: rawDays, operator} = query;
  if (!validShiftSelection(date, rawShift) || typeof date !== 'string' || date < '2020-01-01' || date > getKyivDateStr()
    || (rawDays !== '7' && rawDays !== '30') || typeof operator !== 'string' || !/^[\w.:-]{1,80}$/.test(operator)) {
    return {status: 400, payload: {success: false, error: 'Укажите дату, смену, оператора и период 7 или 30 дней.'}};
  }
  const shift = Number(rawShift) as 1 | 2 | 3 | 4;
  const days = rawDays === '7' ? 7 : 30;
  if (Date.parse(getShiftRangeForDate(date, shift).end) > Date.now()) {
    return {status: 400, payload: {success: false, error: 'Для истории нужна дата завершённой смены.'}};
  }
  const period = historyDates(date, days);
  let dates = period;
  const refresh = body.refresh === true;
  if (method === 'POST') {
    if (!Array.isArray(body.dates) || !body.dates.length || body.dates.length > (refresh ? 1 : historyBatchSize)
      || new Set(body.dates).size !== body.dates.length || !body.dates.every(value => period.includes(value))) {
      return {status: 400, payload: {success: false, error: 'Выберите даты внутри запрошенного периода.'}};
    }
    dates = body.dates;
  }
  const [token, db] = await Promise.all([getOmToken(), getSupabaseClient()]);
  if (!db || isPlaceholderToken(token)) {
    return {status: 503, payload: {success: false, error: 'История пока недоступна. Проверьте подключения.'}};
  }
  const sourceId = createHash('sha256').update(token).digest('hex');
  const {data, error} = await db.from('om_latest_operator_shift_snapshots')
    .select('shift_date,captured_at,payload').eq('source_id', sourceId).eq('shift_index', shift)
    .in('shift_date', dates).abortSignal(AbortSignal.timeout(8000));
  if (error || !data) return {status: 503, payload: {success: false, error: 'Не удалось прочитать архив смен. Повторите позже.'}};
  const saved = new Map((data as Saved[]).map(row => [row.shift_date, row]));
  if (method === 'GET') {
    const entries = dates.map(day => {
      const row = saved.get(day);
      return row ? project(row, operator) : {date: day, status: 'missing'};
    });
    return {status: 200, payload: {success: true, entries}};
  }

  const results = await Promise.all(dates.map(async (day): Promise<{entry: HistoryEntry; warning?: string}> => {
    const stored = saved.get(day);
    if (stored && (!refresh || Date.now() - Date.parse(stored.captured_at) < 60000)) return {entry: project(stored, operator)};
    const fallback = (status: HistoryEntry['status'], warning?: string) => ({
      entry: stored ? project(stored, operator) : {date: day, status}, warning,
    });
    try {
      const report = await loadOperatorShiftReport(day, shift, new Date(), token);
      if (!report.complete || report.partial) return fallback('partial', 'OnlyMonster вернул неполные данные.');
      if (!report.operators.length) return fallback('empty', stored ? 'OnlyMonster не вернул данные для обновления этого снимка.' : undefined);
      const row: Saved = {shift_date: day, captured_at: report.generatedAt, payload: snapshot(report)};
      const {error: writeError} = await db.from('om_operator_shift_snapshots')
        .insert({...row, source_id: sourceId, shift_index: shift}).abortSignal(AbortSignal.timeout(8000));
      if (writeError && writeError.code !== '23505') return fallback('unavailable', 'Не удалось сохранить снимок в архиве.');
      return {entry: project(row, operator)};
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '';
      const limited = message.includes('частоту запросов');
      const denied = message.includes('отклонил API-ключ');
      return fallback('unavailable', limited || denied ? message : 'OnlyMonster временно не вернул данные по одной из дат.');
    }
  }));
  const warnings = [...new Set(results.flatMap(result => result.warning ? [result.warning] : []))];
  return {status: 200, payload: {success: true, entries: results.map(result => result.entry), warnings}};
}
