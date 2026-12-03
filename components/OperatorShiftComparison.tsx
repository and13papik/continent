import React, { useEffect, useRef, useState } from 'react';
import { omMoney } from './OnlyMonsterOperators';
import type { OperatorShiftReport, ShiftOperator } from '../operatorShiftMetrics';

const fields = [
  ['earnings', 'Продажи · NET ≈'], ['messages_count', 'Сообщения'],
  ['sold_messages_count', 'Продано PPV'], ['reply_time_avg', 'Средний ответ'],
] as const;
export function shiftChange(current: number | null | undefined, previous: number | null | undefined): string {
  if (current == null || previous == null) return 'Нет данных';
  if (previous === 0) return current === 0 ? 'Без изменений' : 'Ранее — 0';
  const percent = (current - previous) / previous * 100;
  return Math.abs(percent) < .05 ? 'Без изменений' : `${percent > 0 ? '+' : '−'}${Math.abs(percent).toLocaleString('ru-RU', {maximumFractionDigits: 1})}%`;
}

export default function OperatorShiftComparison({ report, operator, formatDuration }: {
  report: OperatorShiftReport; operator: ShiftOperator; formatDuration: (value?: number | null) => string;
}) {
  const [previous, setPrevious] = useState<OperatorShiftReport | null>(null);
  const [loading, setLoading] = useState(false), [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const date = new Date(Date.parse(`${report.date}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const eligible = report.complete && !report.partial;
  async function load() {
    if (!eligible) return;
    controller.current?.abort();
    const abort = new AbortController(); controller.current = abort;
    setLoading(true); setError(''); setPrevious(null);
    try {
      const query = new URLSearchParams({resource: 'shift-operators', date, shift: String(report.shiftIndex)});
      const response = await fetch(`/api/onlymonster/analytics?${query}`, {signal: abort.signal});
      const value = await response.json();
      if (!response.ok || !value.success || !Array.isArray(value.operators) || value.date !== date || value.shiftIndex !== report.shiftIndex) throw Error(value.error || 'Не удалось загрузить прошлую смену.');
      if (!value.complete || value.partial || !value.range || Date.parse(value.range.end) - Date.parse(value.range.start) !== Date.parse(report.range.end) - Date.parse(report.range.start)) throw Error('Для сравнения нужны полные смены одинаковой длительности.');
      if (!abort.signal.aborted) setPrevious(value);
    } catch (reason) {
      if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : 'Ошибка сравнения.');
    } finally { if (!abort.signal.aborted) setLoading(false); }
  }
  const match = previous?.operators.find(item => item.user_id === operator.user_id);
  return <section className="om-detail-section om-shift-comparison" aria-label="Сравнение смен оператора">
    <header><h3>Сравнение смен</h3><span>{date.split('-').reverse().join('.')} · {report.range.label}</span></header>
    {!eligible ? <p className="om-metric-note">Сравнение доступно для завершённых смен с полными данными. Текущую смену не сравниваем с полным предыдущим днём.</p> : <>
      {!previous && <button className="ct-button" disabled={loading} onClick={load}>{loading ? 'Загрузка…' : 'Сравнить с той же сменой вчера'}</button>}
      {error && <p role="alert" className="om-error">{error}</p>}
      {previous && !match && <p className="om-metric-note">Оператора нет в отчёте прошлой смены. Это не означает нулевые показатели.</p>}
      {match && <><dl>{fields.map(([key, label]) => <div key={key}><dt>{label}<small>Ранее: {key === 'earnings' ? omMoney(match[key]) : key === 'reply_time_avg' ? formatDuration(match[key]) : match[key] ?? '—'}</small></dt><dd>{shiftChange(operator[key], match[key])}</dd></div>)}</dl><p className="om-metric-note">Изменение относительно той же смены предыдущего дня. Процент показывает разницу, а не оценку качества работы.</p></>}
    </>}
  </section>;
}
