import React, { useEffect, useState } from 'react';
import { omMoney } from './OnlyMonsterOperators';
import { type ModelAudienceSales, type ModelPriceReport } from '../modelMetrics';
import type { AttentionMetric } from '../modelAttention';

const dayLabel = (day?: string) => day ? day.slice(5).split('-').reverse().join('.') : '—';
const number = (value: number | null | undefined) => value == null ? '—' : value.toLocaleString('ru-RU', {maximumFractionDigits: 2});

type DayFocus = {date:string;metric:AttentionMetric};

export default function ModelSalesBreakdown({report, view, focus}: {report: ModelPriceReport; view: 'overview' | 'audience'; focus?:DayFocus}) {
  if (report.partial) return <p className="ct-mm-notice" role="status">OnlyMonster вернул часть транзакций. Повторите загрузку для сравнения по дням и покупателям.</p>;
  if (view === 'audience') return <AudienceSales current={report.audience} previous={report.previousAudience}/>;
  return <DailyComparison report={report} focus={focus}/>;
}

function AudienceSales({current, previous}: {current: ModelAudienceSales | null; previous: ModelAudienceSales | null}) {
  const fields = [
    {key: 'buyers', label: 'Уникальные покупатели PPV', suffix: ''},
    {key: 'purchasesPerBuyer', label: 'Покупок PPV на покупателя', suffix: ''},
    {key: 'repeatBuyerShare', label: 'Купили PPV больше одного раза', suffix: '%'},
    {key: 'topThreeGrossShare', label: 'Доля выручки PPV от трёх крупнейших покупателей', suffix: '%'},
  ] as const;
  const label = (value: number | null | undefined, suffix: string) => value == null ? '—' : `${number(value)}${suffix}`;
  const difference = (value: number | null | undefined, baseline: number | null | undefined, suffix: string) => {
    if (value == null || baseline == null) return '—';
    const change = Math.round((value-baseline)*100)/100;
    return `${change > 0 ? '+' : ''}${number(change)}${suffix === '%' ? ' п. п.' : ''}`;
  };
  const topPrices = [...new Set([...(current?.firstPrices.slice(0, 5) ?? []), ...(previous?.firstPrices.slice(0, 5) ?? [])].map(row => row.price))];
  const buyersAt = (period: ModelAudienceSales | null, price: number) => {
    if (!period) return null;
    return period.firstPrices.find(row => row.price === price)?.buyers
      ?? (period.firstPrices.reduce((sum, row) => sum + row.buyers, 0) === period.buyers ? 0 : null);
  };
  return <>
    {(!current || !previous) && <p className="ct-mm-notice" role="status">Часть покупок не удалось связать с покупателями. По этим периодам показатели недоступны.</p>}
    <div className="ct-mm-scroll"><table className="ct-mm-table"><thead><tr><th>Показатель</th><th>Ранее</th><th>Сейчас</th><th>Разница</th></tr></thead><tbody>
      {fields.map(field => <tr key={field.key}><th scope="row">{field.label}</th><td>{label(previous?.[field.key], field.suffix)}</td><td>{label(current?.[field.key], field.suffix)}</td><td>{difference(current?.[field.key],previous?.[field.key],field.suffix)}</td></tr>)}
    </tbody></table></div>
    {topPrices.length > 0 && <section className="ct-mm-chart-panel">
      <header><h4>Цена первой покупки PPV за период</h4></header>
      <p className="ct-mm-note ct-mm-inline-note">Считаем первую покупку платного сообщения каждого покупателя внутри периода.</p>
      <div className="ct-mm-scroll"><table className="ct-mm-table"><thead><tr><th>Популярные цены</th><th>Покупатели ранее</th><th>Покупатели сейчас</th></tr></thead><tbody>
        {topPrices.map(price => <tr key={price}><th scope="row">{omMoney(price)}</th><td>{number(buyersAt(previous, price))}</td><td>{number(buyersAt(current, price))}</td></tr>)}
      </tbody></table></div>
    </section>}
  </>;
}

function DailyComparison({report,focus}: {report: ModelPriceReport;focus?:DayFocus}) {
  const [picked, setPicked] = useState<number | null>(null);
  const [field, setField] = useState<'ppvGross' | 'gross'>('gross');
  const focusDate = focus?.date, focusMetric = focus?.metric;
  useEffect(() => {
    if (!focusDate || !focusMetric) return;
    const index = report.days.findIndex(day => day.date === focusDate);
    if (index >= 0) setPicked(index);
    setField(focusMetric);
  }, [report.days,focusDate,focusMetric]);
  const days = Array.from({length: Math.max(report.days.length, report.previousDays.length)}, (_, index) => ({
    current: report.days[index], previous: report.previousDays[index], number: index + 1,
  }));
  const max = Math.max(1, ...days.flatMap(day => [day.current?.[field] ?? 0, day.previous?.[field] ?? 0]));
  const delta = (current?: number, previous?: number) => current === undefined || previous === undefined ? '—'
    : `${current > previous ? '+' : current < previous ? '−' : ''}${omMoney(Math.abs(current - previous))}`;
  const row = picked === null ? null : days[picked];
  const paired = days.flatMap((day,index) => day.current && day.previous ? [{index,day,delta:day.current[field]-day.previous[field]}] : []);
  const notable = paired.filter(item => item.delta !== 0).sort((a,b) => Math.abs(b.delta)-Math.abs(a.delta)).slice(0,3);
  const declines = paired.filter(item => item.delta < 0);
  const deepest = declines.reduce<typeof declines[number] | null>((worst,item) => !worst || item.delta < worst.delta ? item : worst,null);
  const declineShare = deepest ? deepest.delta/declines.reduce((sum,item) => sum+item.delta,0) : 0;
  return <div className="ct-mm-chart-panel">
    <header><div className="ct-mm-chart-legend"><span>Ранее</span><span>Сейчас</span></div><label>Показатель <select aria-label="Продажи по дням" value={field} onChange={event => setField(event.target.value as 'ppvGross' | 'gross')}><option value="gross">Все покупки</option><option value="ppvGross">PPV</option></select></label></header>
    {report.unknownAmounts > 0 && <p className="ct-mm-note ct-mm-inline-note">Транзакции без суммы исключены.</p>}
    <div className="ct-mm-chart ct-mm-paired-chart" aria-label="График продаж по дням">{days.map((day, index) => {
      const label = `${day.number} день периода. ${dayLabel(day.previous?.date)} ${omMoney(day.previous?.[field])}. ${dayLabel(day.current?.date)} ${omMoney(day.current?.[field])}`;
      return <button key={day.number} aria-label={label} aria-pressed={picked === index} title={label} onClick={() => setPicked(index)}>
        {day.previous && <i data-series="previous" style={{height: `max(2px, ${day.previous[field] / max * 100}%)`}}/>}
        {day.current && <i data-series="current" style={{height: `max(2px, ${day.current[field] / max * 100}%)`}}/>}
      </button>;
    })}</div>
    <div className="ct-mm-chart-labels"><span>День 1</span><strong aria-live="polite">{row ? `${dayLabel(row.previous?.date)} ${omMoney(row.previous?.[field])} → ${dayLabel(row.current?.date)} ${omMoney(row.current?.[field])} · ${delta(row.current?.[field], row.previous?.[field])}` : ''}</strong><span>День {days.length}</span></div>
    {notable.length > 0 && <div className="ct-mm-notable-days"><h4>Дни с наибольшим изменением</h4>
      {deepest && declines.length >= 2 && declineShare >= .4 && <p className="ct-mm-note ct-mm-inline-note">{dayLabel(deepest.day.current?.date)} дал {Math.round(declineShare*100)}% суммы просадок по сопоставимым дням.</p>}
      <div className="ct-mm-actions">{notable.map(item => <button key={item.index} type="button" className="ct-button" aria-pressed={picked === item.index} onClick={() => setPicked(item.index)}>
        {dayLabel(item.day.current?.date)} <strong data-color={item.delta < 0 ? 'down' : 'up'}>{delta(item.day.current?.[field],item.day.previous?.[field])}</strong>
      </button>)}</div></div>}
    <details className="ct-mm-day-table"><summary>Все дни и разница</summary><div className="ct-mm-scroll"><table className="ct-mm-table">
      <thead><tr><th>День периода</th><th>Ранее</th><th>Сейчас</th><th>Разница</th></tr></thead><tbody>{days.map(day => <tr key={day.number}><th scope="row">{day.number}</th><td>{dayLabel(day.previous?.date)} · {omMoney(day.previous?.[field])}</td><td>{dayLabel(day.current?.date)} · {omMoney(day.current?.[field])}</td><td>{delta(day.current?.[field], day.previous?.[field])}</td></tr>)}</tbody>
    </table></div></details>
  </div>;
}
