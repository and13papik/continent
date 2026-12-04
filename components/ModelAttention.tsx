import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, ArrowRight, RefreshCw } from 'lucide-react';
import { attentionMetricLabels, type ModelAttentionReport, type ModelAttentionSignal } from '../modelAttention';
import { omMoney } from './OnlyMonsterOperators';

const clock = new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit'});
export const attentionDayLabel = (date: string) => date.slice(5).split('-').reverse().join('.');
export const signedAttentionMoney = (number: number) => `${number < 0 ? '−' : '+'}${omMoney(Math.abs(number))}`;

export default function ModelAttention({load,errorLabel,onOpen}: {
  load:(query:URLSearchParams,signal:AbortSignal) => Promise<ModelAttentionReport>;
  errorLabel:(error:unknown) => string;
  onOpen:(signal:ModelAttentionSignal) => void;
}) {
  const [report,setReport] = useState<ModelAttentionReport | null>(null);
  const [busy,setBusy] = useState(true);
  const [error,setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    setError('');
    try {
      const body = await load(new URLSearchParams({resource:'model-attention'}),request.signal);
      if (!request.signal.aborted) setReport(body);
    } catch (reason) {
      if (!request.signal.aborted) setError(errorLabel(reason));
    } finally {
      if (active.current === request) active.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }, [load,errorLabel]);
  useEffect(() => {
    void refresh();
    return () => {active.current?.abort();active.current = null;};
  }, [refresh]);

  return <section className="ct-mm-panel ct-mm-attention" aria-label="Что требует внимания" aria-busy={busy}>
    <header className="ct-mm-heading">
      <div className="ct-mm-attention-heading"><Activity size={19} aria-hidden="true"/><div><h2>Что требует внимания</h2>
        <p>{report ? `${attentionDayLabel(report.period.startDate)}–${attentionDayLabel(report.period.endDate)} · последние 3 завершённых дня по Киеву` : 'Последние 3 завершённых дня по Киеву'}</p></div></div>
      <button type="button" className="ct-button" disabled={busy} onClick={() => void refresh()}><RefreshCw size={14} aria-hidden="true"/>{busy ? 'Проверяем…' : 'Обновить сигналы'}</button>
    </header>
    {error && <p className="ct-mm-notice" role="alert">{error}{report ? ' Показаны предыдущие сигналы.' : ''}</p>}
    {busy && !report && <p className="ct-mm-note" role="status">Сравниваем выручку с теми же днями недели за последние 4 недели…</p>}
    {report && <>
      {report.signals.length > 0 && <ul className="ct-mm-attention-list">
        {report.signals.map(signal => <li key={signal.account.id}><button type="button" className="ct-mm-attention-item"
          aria-label={`Открыть сигнал по модели ${signal.account.name}`} onClick={() => onOpen(signal)}>
          <strong>{signal.account.name}</strong>
          <span className="ct-mm-change" data-color={signal.direction}>{signedAttentionMoney(signal.impact)}</span>
          <span>{attentionMetricLabels[signal.metric]} {signal.direction === 'down' ? 'ниже' : 'выше'} обычного {signal.days.length === 1 ? 'за последний день' : `${signal.days.length} дня подряд`}</span>
          <ArrowRight size={14} aria-hidden="true"/>
        </button></li>)}
      </ul>}
      {report.signals.length === 0 && <p className="ct-mm-note">{report.compared ? 'Среди моделей с сопоставимыми данными резких или устойчивых отклонений нет.'
        : 'Пока нет моделей с достаточной историей для сравнения по дням недели.'}</p>}
      <p className="ct-mm-attention-meta">Есть сравнение по {report.compared} из {report.total} моделей{report.checked < report.total && ` · полные покупки получены по ${report.checked}`}. Сравниваем с медианой по тем же дням недели за 4 недели. Суммы до комиссии{Number.isFinite(Date.parse(report.generatedAt)) && ` · снимок ${clock.format(new Date(report.generatedAt))}`}.</p>
    </>}
  </section>;
}
