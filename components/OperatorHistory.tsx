import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowDownToLine, ChartNoAxesCombined, RotateCw, TrendingUp } from 'lucide-react';
import { historyBatchSize, historyFindings, historyValue, offsetShiftDate, summarizeHistory, trendMetrics, trendPoint, type HistoryDays, type HistoryEntry, type TrendMetric } from '../operatorHistory';
import type { OperatorShiftReport, ShiftOperator } from '../operatorShiftMetrics';
import { omMoney } from './OnlyMonsterOperators';
import { shiftChange } from './OperatorShiftComparison';

const dayLabel = (date: string) => date.slice(5).split('-').reverse().join('.');
const statuses = {
  ready: 'Данные получены', absent: 'Оператора нет в отчёте', missing: 'Нет снимка',
  empty: 'OnlyMonster не вернул данные', partial: 'Неполные данные', unavailable: 'Ошибка загрузки',
};

export default function OperatorHistory({ report, operator, formatDuration }: {
  report: OperatorShiftReport; operator: ShiftOperator; formatDuration: (value?: number | null) => string;
}) {
  const [days, setDays] = useState<HistoryDays>(7);
  const [model, setModel] = useState('');
  const through = report.complete ? report.date : offsetShiftDate(report.date, -1);
  return <section className="om-history" aria-label="Динамика оператора">
    <header className="om-history-filter">
      <div className="om-segment" aria-label="Период сравнения">
        {([7, 30] as const).map(period => <button key={period} type="button" aria-pressed={days === period} onClick={() => setDays(period)}>{period} дней</button>)}
      </div>
      <span>{report.range.label} · Киев</span>
    </header>
    <PeriodHistory key={`${through}:${report.shiftIndex}:${operator.user_id}:${days}`} days={days} through={through} shift={report.shiftIndex} operator={operator.user_id} model={model} setModel={setModel} formatDuration={formatDuration}/>
  </section>;
}

function PeriodHistory({ days, through, shift, operator, model, setModel, formatDuration }: {
  days: HistoryDays; through: string; shift: number; operator: string; model: string; setModel: (value: string) => void;
  formatDuration: (value?: number | null) => string;
}) {
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [progress, setProgress] = useState<{done: number; total: number} | null>(null);
  const [message, setMessage] = useState('');
  const [metric, setMetric] = useState<TrendMetric['key']>('earnings');
  const [picked, setPicked] = useState('');
  const abort = useRef<AbortController | null>(null);
  const endpoint = `/api/onlymonster/analytics?${new URLSearchParams({resource: 'operator-history', date: through, shift: String(shift), days: String(days), operator})}`;

  useEffect(() => {
    setLoading(true);
    setMessage('');
    const request = new AbortController();
    abort.current = request;
    void fetchHistory(endpoint, request.signal).then(result => {
      if (!request.signal.aborted) setEntries(result.entries);
    }).catch(error => {
      if (!request.signal.aborted) setMessage(error instanceof Error ? error.message : 'Не удалось прочитать историю.');
    }).finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => abort.current?.abort();
  }, [endpoint, attempt]);

  const pending = entries.filter(row => ['missing', 'empty', 'partial', 'unavailable'].includes(row.status));
  const recent = [...entries].reverse().find(row => row.capturedAt);
  const modelOptions = useMemo(() => new Map(entries.flatMap(row => Object.keys(row.byModel ?? {})
    .map(id => [id, row.models?.[id] ?? id] as const))), [entries]);
  const activeModel = modelOptions.has(model) ? model : '';
  const previous = summarizeHistory(entries.slice(0, days), activeModel);
  const current = summarizeHistory(entries.slice(days), activeModel);
  const findings = historyFindings(entries, days, activeModel);
  const chosen = trendMetrics.find(item => item.key === metric)!;
  const points = entries.map(entry => trendPoint(historyValue(entry, activeModel), metric));
  const maximum = Math.max(1, ...points.map(value => value ?? 0));
  const selected = entries.find(entry => entry.date === picked);
  const compareReady = Math.min(previous.covered, current.covered) >= Math.ceil(days * .8);
  const format = (value: number | null, kind: TrendMetric) => value === null ? '—' : kind.unit === 'money' ? omMoney(value)
    : kind.unit === 'seconds' ? formatDuration(value) : value.toLocaleString('ru-RU', {maximumFractionDigits: 1});

  async function load(dates: string[], refresh = false) {
    const request = new AbortController();
    abort.current = request;
    setMessage('');
    setProgress({done: 0, total: dates.length});
    const warnings = new Set<string>();
    try {
      for (let offset = 0; offset < dates.length; offset += historyBatchSize) {
        const batch = dates.slice(offset, offset + historyBatchSize);
        const result = await fetchHistory(endpoint, request.signal, {dates: batch, refresh});
        if (request.signal.aborted) return;
        const updated = new Map(result.entries.map(row => [row.date, row]));
        setEntries(previousEntries => previousEntries.map(row => updated.get(row.date) ?? row));
        setProgress({done: offset + batch.length, total: dates.length});
        for (const warning of result.warnings ?? []) warnings.add(warning);
        if (result.warnings?.some(warning => /частоту запросов|отклонил API-ключ|сохранить снимок/.test(warning))) break;
      }
      if (warnings.size) setMessage([...warnings].join(' '));
    } catch (error) {
      if (!request.signal.aborted) setMessage(error instanceof Error ? error.message : 'Не удалось загрузить часть смен.');
    } finally { if (!request.signal.aborted) setProgress(null); }
  }

  if (loading) return <p className="om-metric-note" role="status">Читаем архив смен…</p>;
  return <>
    <section className="om-detail-section om-history-source">
      <header><h3>История смен</h3><span>{dayLabel(offsetShiftDate(through, 1 - days * 2))} – {dayLabel(through)}</span></header>
      <p className="om-metric-note">Снимки есть за {entries.filter(row => row.capturedAt).length} из {days * 2} смен. Даты считаются по началу смены.</p>
      <div className="om-history-actions">
        {entries.length === 0 && <button className="ct-button" onClick={() => setAttempt(value => value + 1)}><RotateCw size={13}/> Повторить</button>}
        {pending.length > 0 && <button className="ct-button ct-button-primary" disabled={!!progress} onClick={() => void load(pending.map(row => row.date).reverse())}><ArrowDownToLine size={14}/> Загрузить из OnlyMonster</button>}
        {recent && <button className="ct-button" disabled={!!progress} onClick={() => void load([recent.date], true)} title={`Смена ${dayLabel(recent.date)}`}><RotateCw size={13}/> Обновить {dayLabel(recent.date)}</button>}
        {progress && <button className="ct-button" onClick={() => { abort.current?.abort(); setProgress(null); }}>Остановить</button>}
      </div>
      {progress && <div className="om-history-progress" role="status"><progress value={progress.done} max={progress.total}/><span>Проверено {progress.done} из {progress.total}</span></div>}
      {message && <p className="om-metric-note" role="status">{message}</p>}
      {modelOptions.size > 0 && <label className="om-history-select">Модель <select aria-label="Модель" value={activeModel} onChange={event => setModel(event.target.value)}><option value="">Все модели</option>{[...modelOptions.entries()].map(([id, name]) => <option value={id} key={id}>{name}</option>)}</select></label>}
    </section>
    {entries.some(row => row.capturedAt) && <>
      <section className="om-detail-section">
        <header><h3><ChartNoAxesCombined size={16}/> Динамика по сменам</h3></header>
        <label className="om-history-select">Показатель <select aria-label="Показатель" value={metric} onChange={event => setMetric(event.target.value as TrendMetric['key'])}>{trendMetrics.map(item => <option key={item.key} value={item.key}>{item.label.replace(' / смену', '')}</option>)}</select></label>
        <div className="om-history-chart" aria-label={`График: ${chosen.label}`}>
          {entries.map((entry, index) => {
            const value = points[index];
            const label = `${dayLabel(entry.date)} · ${value === null ? entry.status === 'ready' ? 'Показатель недоступен' : statuses[entry.status] : format(value, chosen)}`;
            return <button type="button" key={entry.date} aria-label={label} title={label} aria-pressed={picked === entry.date} data-current={index >= days} data-gap={value === null} onClick={() => setPicked(entry.date)}><i style={{height: value === null ? '4px' : `max(2px, ${value / maximum * 100}%)`}}/></button>;
          })}
        </div>
        <div className="om-chart-labels"><span>{dayLabel(entries[0].date)}</span><span>{dayLabel(entries[days].date)}</span><span>{dayLabel(through)}</span></div>
        {selected && <div className="om-history-point"><strong>{dayLabel(selected.date)}</strong><span>{format(trendPoint(historyValue(selected, activeModel), metric), chosen)} · {statuses[selected.status]}</span>{selected.capturedAt && <small>Снимок {new Date(selected.capturedAt).toLocaleString('ru-RU', {timeZone: 'Europe/Kyiv'})}{selected.durationMinutes !== 360 ? ` · ${selected.durationMinutes} мин` : ''}</small>}</div>}
      </section>
      <section className="om-detail-section">
        <header><h3>Сравнение периодов</h3></header>
        <p className="om-metric-note">Смен с активностью в выборке: {previous.shifts} ранее · {current.shifts} сейчас. Сравнение использует завершённые смены по 6 часов.</p>
        <table className="om-history-table"><thead><tr><th>Показатель</th><th>Ранее</th><th>Сейчас</th><th>Разница</th></tr></thead><tbody>
          {trendMetrics.map((item, index) => {
            const before = previous.values[index], after = current.values[index];
            return <tr key={item.key}><th scope="row">{item.label}</th><td>{format(before.value, item)}<small>{before.count} смен</small></td><td>{format(after.value, item)}<small>{after.count} смен</small></td><td>{compareReady && Math.min(before.count, after.count) >= 3 && before.value !== null && after.value !== null ? shiftChange(after.value, before.value) : '—'}</td></tr>;
          })}
        </tbody></table>
        {!compareReady && <p className="om-metric-note">Для процентов необходимо покрытие не менее 80% в каждом периоде.</p>}
        <p className="om-metric-note">Для среднего времени ответа за период нужно число измеренных ответов. Доступные значения по сменам видны на графике.</p>
      </section>
      <section className="om-detail-section">
        <header><h3>Что изменилось</h3></header>
        {findings.length ? <ul className="om-history-findings">{findings.map(finding => <li key={finding.metric.key} data-positive={finding.positive}>
          {finding.positive ? <TrendingUp size={17}/> : <AlertCircle size={17}/>}
          <div><strong>{finding.title}</strong><p>{format(finding.before.value, finding.metric)} → {format(finding.after.value, finding.metric)} · {finding.before.count} / {finding.after.count} смен</p><p>{finding.action}</p></div>
        </li>)}</ul> : <p className="om-metric-note">Заметных изменений пока не выделено. Для сигнала нужны сопоставимые модели, достаточно данных и хотя бы 3 измеренные смены в каждом периоде.</p>}
      </section>
    </>}
  </>;
}

async function fetchHistory(endpoint: string, signal: AbortSignal, body?: {dates: string[]; refresh: boolean}) {
  const response = await fetch(endpoint, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(body ? 55000 : 15000)]),
    ...(body && {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)}),
  });
  const data = await response.json();
  if (!response.ok || !data.success || !Array.isArray(data.entries)) throw Error(data.error || 'История временно недоступна.');
  return data as {entries: HistoryEntry[]; warnings?: string[]};
}
