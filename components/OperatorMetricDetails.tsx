import React, { useRef, useState } from 'react';
import { Coins, MessageCircle, Send, X } from 'lucide-react';
import { analysisFields, type MetricKey } from '../shiftAnalysis';
import type { OperatorShiftReport, ShiftOperator } from '../operatorShiftMetrics';
import { omMoney } from './OnlyMonsterOperators';
import OperatorShiftComparison from './OperatorShiftComparison';
import OperatorHistory from './OperatorHistory';

const sales: MetricKey[] = ['sold_messages_price_sum', 'sold_posts_price_sum', 'tips_amount_sum', 'ppvAverage'];
const messages: MetricKey[] = ['typed_messages_count', 'copied_messages_count', 'template_messages_count', 'internal_templates_count', 'free_media_messages_count'];
export default function OperatorMetricDetails({ operator: op, report, models, modelAvatars, onClose, onReviewPpv, formatDuration }: {
  operator: ShiftOperator; report: OperatorShiftReport; models: React.ReactNode; modelAvatars: React.ReactNode;
  onClose: () => void; onReviewPpv: () => void; formatDuration: (value?: number | null) => string;
}) {
  const [view, setView] = useState<'shift' | 'history'>('shift');
  const body = useRef<HTMLDivElement>(null);
  const selectView = (value: typeof view) => {
    setView(value);
    if (body.current) body.current.scrollTop = 0;
  };
  const rows = (keys: MetricKey[]) => <dl>{keys.map(key => <div key={key}><dt>{analysisFields[key][0]}</dt><dd>{op.metrics[key] == null ? '—' : analysisFields[key][1] === 'money' ? omMoney(op.metrics[key]) : op.metrics[key]}</dd></div>)}</dl>;
  const ratio = op.metrics.soldSentRatio;
  return <div className="om-drawer-layout">
    <header className="om-drawer-heading"><div><span className="om-detail-eyebrow">СТАТИСТИКА ОПЕРАТОРА</span><div className="om-drawer-identity"><div className="om-model-avatars">{modelAvatars}</div><h2 id="operator-metrics-title">{op.name}</h2></div><p>{report.date.split('-').reverse().join('.')} · {report.range.label} · Киев</p><div className="om-model-chips">{models}</div></div><button className="ct-button" aria-label="Закрыть статистику" onClick={onClose} autoFocus><X size={18}/></button></header>
    <div className="om-drawer-switch"><div className="om-segment" aria-label="Раздел статистики"><button aria-pressed={view === 'shift'} onClick={() => selectView('shift')}>Смена</button><button aria-pressed={view === 'history'} onClick={() => selectView('history')}>Динамика</button></div></div>
    <div className="om-drawer-body" ref={body}>
      {view === 'history' ? <OperatorHistory report={report} operator={op} formatDuration={formatDuration}/> : <>
      <section className="om-detail-section"><header><h3><Coins size={16}/> Продажи</h3><span>За выбранную смену</span></header>
        <div className="om-detail-income" data-neutral={!(Number(op.earnings)>0) || undefined}><div><span>Продажи оператора</span><small>NET ≈ · после комиссии 20%</small></div><strong>{omMoney(op.earnings)}</strong></div>
        {rows(sales)}
      </section>
      <section className="om-detail-section"><header><h3><MessageCircle size={16}/> Общение</h3></header>
        <div className="om-detail-highlights"><div><span>Сообщения</span><strong>{op.messages_count ?? '—'}</strong></div><div><span>Средний ответ</span><strong>{formatDuration(op.reply_time_avg)}</strong></div></div>
        {rows(messages)}
      </section>
      <section className="om-detail-section"><header><h3><Send size={16}/> PPV</h3><span>Платные сообщения</span></header>
        <div className="om-ppv-flow"><div><strong>{op.paid_messages_count ?? '—'}</strong><span>Отправлено</span></div><span aria-hidden="true">→</span><div><strong>{op.sold_messages_count ?? '—'}</strong><span>Продано</span></div><div><strong>{ratio == null ? '—' : `${ratio.toLocaleString('ru-RU', {maximumFractionDigits: 1})}%`}</strong><span>Продано / отправлено</span></div></div>
        <p className="om-metric-note">Покупки могут относиться к сообщениям прошлых смен. Это соотношение за период, а не конверсия конкретной рассылки.</p>
        <button type="button" className="ct-button" onClick={onReviewPpv}><MessageCircle size={15}/>PPV без покупки</button>
      </section>
      <OperatorShiftComparison key={`${report.generatedAt}:${op.user_id}`} report={report} operator={op} formatDuration={formatDuration}/>
      <footer className="om-drawer-footnote">ID: {op.user_id} · Источник: OnlyMonster<p>«—» — нет измерений или данных для корректного расчёта. NET ≈ рассчитан от продаж PPV, постов и чаевых. Снимок обновляется вручную.</p></footer>
      </>}
    </div>
  </div>;
}
