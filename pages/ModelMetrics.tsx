import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, ChartNoAxesCombined, RefreshCw, TrendingUp, UserRound } from 'lucide-react';
import { omMoney } from '../components/OnlyMonsterOperators';
import MetricsNavigation from '../components/MetricsNavigation';
import { getKyivDateStr } from '../api/_lib/shifts';
import { modelDayCount, modelFields, modelObservations, offsetModelMonth, priceBands, revenueChanges, type ModelField, type ModelOverview, type ModelPeriod, type ModelPortfolio, type ModelPriceReport, type ModelRange } from '../modelMetrics';
import ModelSalesBreakdown from '../components/ModelSalesBreakdown';
import ModelCampaignPrices from '../components/ModelCampaignPrices';
import './ModelMetrics.css';

const countFields = new Set<ModelField>(['spenders_count', 'new_fans_count', 'renewed_paid_fans_count', 'transactions_count', 'new_spenders_count', 'spender_transactions_avg', 'tracking_links_fans_count', 'trial_links_fans_count']);
const performanceFields: ModelField[] = ['total_revenue', 'ppv_revenue', 'subs_revenue', 'tips_revenue', 'post_revenue', 'spenders_count', 'new_fans_count', 'renewed_paid_fans_count', 'spender_revenue_avg', 'transactions_count'];
const audienceFields: ModelField[] = ['new_fans_count', 'new_spenders_count', 'new_fan_to_spender_conversion_percent', 'new_fan_revenue_avg', 'new_fans_revenue', 'existing_fans_revenue', 'spender_transactions_avg', 'tracking_links_fans_count', 'trial_links_fans_count'];
const dayLabel = (day: string) => day.slice(5).split('-').reverse().join('.');
const dateLabel = ({startDate, endDate}: ModelPeriod) => `${dayLabel(startDate)} – ${dayLabel(endDate)}.${endDate.slice(0, 4)}`;
const number = (value: number | null | undefined) => value == null ? '—' : value.toLocaleString('ru-RU', {maximumFractionDigits: 2});
const valueLabel = (field: ModelField, value: number | null | undefined) => field === 'new_fan_to_spender_conversion_percent' ? value == null ? '—' : `${number(value)}%` : countFields.has(field) ? number(value) : omMoney(value);
const percent = (change: number) => `${change > 0 ? '+' : ''}${change.toLocaleString('ru-RU', {maximumFractionDigits: 1})}%`;
const signedMoney = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${omMoney(Math.abs(value))}`;

function changeOf(current: number | null | undefined, previous: number | null | undefined) {
  if (current == null || previous == null) return {text: '—', color: undefined};
  if (previous < 0) return {text: '—', color: undefined};
  if (previous === 0) return {text: current === previous ? '0%' : current > 0 ? 'С нуля' : '—', color: current > previous ? 'up' : undefined};
  const delta = Math.round((current - previous) / previous * 1000) / 10;
  return {text: percent(delta), color: delta > 0 ? 'up' : delta < 0 ? 'down' : undefined};
}

export async function getModelReport<T>(query: URLSearchParams, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/api/onlymonster/analytics?${query}`, {signal: AbortSignal.any([signal, AbortSignal.timeout(52000)])});
  const responseBody = await response.json();
  if (!response.ok || responseBody.success !== true) throw Error(responseBody.error || 'Не удалось получить данные OnlyMonster.');
  return responseBody;
}

export function modelErrorLabel(error: unknown) {
  if (error instanceof Error && !['TimeoutError', 'SyntaxError', 'TypeError'].includes(error.name)) return error.message;
  return 'Данные временно недоступны. Повторите загрузку.';
}

export function modelRangeParams(range: ModelRange, resource: string, account?: string) {
  const query = 'days' in range ? new URLSearchParams({resource, days: String(range.days)})
    : new URLSearchParams({resource, month: range.month, baseline: range.baseline});
  if (account) query.set('account', account);
  return query;
}

export default function ModelMetrics() {
  const [range, setRange] = useState<ModelRange>({days: 7});
  const [report, setReport] = useState<ModelPortfolio | null>(null);
  const [accountId, setAccountId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [order, setOrder] = useState<'amount' | 'drops' | 'gains'>('amount');
  const abort = useRef<AbortController | null>(null);
  const detailsHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const account = report?.accounts.find(row => row.id === accountId);
  const lastMonth = offsetModelMonth(getKyivDateStr().slice(0, 7), -1);
  const difference = (row: ModelOverview) => row.current?.total_revenue == null || row.previous?.total_revenue == null ? null : row.current.total_revenue - row.previous.total_revenue;
  const rows = [...(report?.accounts ?? [])].sort((a, b) => {
    if (order === 'amount') return (b.current?.total_revenue ?? -Infinity) - (a.current?.total_revenue ?? -Infinity);
    const left = difference(a), right = difference(b);
    return left === null ? (right === null ? 0 : 1) : right === null ? -1 : order === 'drops' ? left - right : right - left;
  });
  const invalidMonths = 'month' in range && (!range.month || !range.baseline || range.baseline >= range.month || range.month > lastMonth || range.baseline < '2016-02');

  function chooseRange(next: ModelRange) {
    if (JSON.stringify(next) === JSON.stringify(range)) return;
    abort.current?.abort();
    setRange(next);
    setReport(null);
    setLoading(false);
    setError('');
  }

  async function load() {
    abort.current?.abort();
    const request = new AbortController();
    abort.current = request;
    setLoading(true);
    setError('');
    try {
      const result = await getModelReport<ModelPortfolio>(modelRangeParams(range, 'model-metrics'), request.signal);
      if (!request.signal.aborted) setReport(result);
    } catch (reason) {
      if (!request.signal.aborted) setError(modelErrorLabel(reason));
    } finally { if (!request.signal.aborted) setLoading(false); }
  }

  useEffect(() => {
    if (!accountId || !detailsHeading.current) return;
    detailsHeading.current.focus({preventScroll: true});
    detailsHeading.current.scrollIntoView({block: 'nearest'});
  }, [accountId]);

  return <div className="ct-page ct-model-metrics">
    <MetricsNavigation />
    <header className="ct-page-heading"><div><h1>Метрика моделей</h1><p>OnlyFans · данные аккаунтов OnlyMonster</p></div></header>
    <section className="ct-mm-panel ct-mm-toolbar" aria-label="Период метрик моделей">
      <div className="ct-mm-period" aria-label="Число дней">
        {([7, 30] as const).map(days => <button key={days} aria-pressed={'days' in range && days === range.days} onClick={() => chooseRange({days})}>{days} дней</button>)}
        <button aria-pressed={'month' in range} onClick={() => { if ('days' in range) chooseRange({month: lastMonth, baseline: offsetModelMonth(lastMonth, -1)}); }}>Месяцы</button>
      </div>
      <p>{report ? `${dateLabel(report.current)} к ${dateLabel(report.previous)}` : 'Завершённые дни · Киев'}</p>
      <button className="ct-button ct-button-primary" disabled={loading || invalidMonths} onClick={() => void load()}><RefreshCw size={15}/>{loading ? 'Загрузка…' : report ? 'Обновить' : 'Загрузить метрики'}</button>
      {'month' in range && <div className="ct-mm-month-inputs"><label>Месяц<input type="month" min="2016-03" max={lastMonth} value={range.month} onChange={event => {
        const month = event.target.value;
        chooseRange({...range, month, baseline: month && range.baseline >= month ? offsetModelMonth(month, -1) : range.baseline});
      }}/></label><label>Сравнить с<input type="month" min="2016-02" max={range.month ? offsetModelMonth(range.month, -1) : lastMonth} value={range.baseline} onChange={event => chooseRange({...range, baseline: event.target.value})}/></label>
      {invalidMonths && <p>Выберите два завершённых месяца. Месяц сравнения должен быть раньше.</p>}</div>}
    </section>
    {error && <p className="ct-mm-notice" role="alert">{error}{report ? ' Показан предыдущий снимок.' : ''}</p>}
    {loading && !report && <p className="ct-mm-placeholder" role="status">Загружаем сводку по моделям…</p>}
    {!loading && !report && !error && <p className="ct-mm-placeholder">Загрузите метрики, чтобы сравнить продажи и подписки по моделям.</p>}
    {report && <section className="ct-mm-panel" aria-label="Сводка по моделям" aria-busy={loading}>
      <header className="ct-mm-heading"><div><h2>Сводка по моделям</h2><p>NET · после комиссии платформы</p></div><label className="ct-mm-select">Сортировка <select aria-label="Сортировка моделей" value={order} onChange={event => setOrder(event.target.value as typeof order)}><option value="amount">По выручке</option><option value="drops">Крупнейшие просадки</option><option value="gains">Наибольший рост</option></select></label></header>
      {rows.some(row => row.error) && <p className="ct-mm-notice" role="status">Для части моделей не удалось получить оба периода. Раскройте модель, чтобы увидеть причину.</p>}
      {rows.length ? <div className="ct-mm-scroll"><table className="ct-mm-table ct-mm-portfolio">
        <thead><tr><th>Модель</th><th>Выручка</th><th>Изменение NET</th><th>PPV</th><th>Подписки</th><th>Покупатели</th></tr></thead>
        <tbody>{rows.map(row => {
          const change = changeOf(row.current?.total_revenue, row.previous?.total_revenue);
          const delta = difference(row);
          return <tr key={row.id} data-selected={accountId === row.id}><th scope="row"><button className="ct-mm-model" onClick={() => setAccountId(row.id)} aria-pressed={accountId === row.id}><ModelAvatar model={row}/><span>{row.name}</span></button></th>
            <td>{omMoney(row.current?.total_revenue)}</td><td className="ct-mm-delta">{delta === null ? '—' : signedMoney(delta)} <span className="ct-mm-change" data-color={delta == null || delta === 0 ? undefined : delta > 0 ? 'up' : 'down'}>{change.text}</span></td><td>{omMoney(row.current?.ppv_revenue)}</td><td>{omMoney(row.current?.subs_revenue)}</td><td>{number(row.current?.spenders_count)}</td></tr>;
        })}</tbody>
      </table></div> : <p className="ct-mm-placeholder">OnlyMonster не вернул доступных аккаунтов OnlyFans.</p>}
    </section>}
    {report && account && <ModelDetail key={`${account.id}:${report.current.startDate}:${report.previous.startDate}:${report.generatedAt}`} account={account} report={report} range={range} headingRef={detailsHeading}/>}
  </div>;
}

function ModelAvatar({model}: {model: ModelOverview}) {
  return <span className="ct-mm-avatar"><UserRound size={15}/>{model.avatar && <img src={model.avatar} alt="" loading="lazy" referrerPolicy="no-referrer" onError={event => {event.currentTarget.style.display = 'none';}}/>}</span>;
}

function ModelDetail({ account, report, range, headingRef }: {
  account: ModelOverview; report: ModelPortfolio; range: ModelRange; headingRef: React.Ref<HTMLHeadingElement>;
}) {
  const [view, setView] = useState<'overview' | 'audience' | 'prices'>('overview');
  const [priceReport, setPriceReport] = useState<ModelPriceReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const observations = account.current && account.previous ? modelObservations(account.current, account.previous) : [];
  const changes = account.current && account.previous ? revenueChanges(account.current, account.previous) : [];
  const views = [{id: 'overview', name: 'Динамика'}, {id: 'audience', name: 'Аудитория'}, {id: 'prices', name: 'Цены и рассылки'}] as const;

  async function loadPrices() {
    abort.current?.abort();
    const request = new AbortController();
    abort.current = request;
    setLoading(true);
    setError('');
    try {
      const query = modelRangeParams(range, 'model-prices', account.id);
      const result = await getModelReport<ModelPriceReport>(query, request.signal);
      if (result.current.endDate !== report.current.endDate) throw Error('Начался новый отчётный день. Обновите сводку и снова откройте цены.');
      if (!request.signal.aborted) setPriceReport(result);
    } catch (reason) {
      if (!request.signal.aborted) setError(modelErrorLabel(reason));
    } finally { if (!request.signal.aborted) setLoading(false); }
  }

  return <section className="ct-mm-detail" aria-labelledby="model-insights-heading">
    <header className="ct-mm-model-title"><ModelAvatar model={account}/><div><h2 id="model-insights-heading" ref={headingRef} tabIndex={-1}>{account.name}</h2><p>{dateLabel(report.current)} к {dateLabel(report.previous)}</p></div></header>
    <div className="ct-mm-period ct-mm-detail-tabs" aria-label="Разделы статистики модели">{views.map(tab => <button key={tab.id} aria-pressed={view === tab.id} onClick={() => setView(tab.id)}>{tab.name}</button>)}</div>
    {account.error && <p className="ct-mm-notice" role="status">{account.error}</p>}
    {view === 'overview' && <div className="ct-mm-detail-grid">
      <section className="ct-mm-panel"><header className="ct-mm-heading"><h3>Сравнение периодов</h3></header>
        <ComparisonTable fields={performanceFields} account={account} periods={report}/>
      </section>
      <div className="ct-mm-stack">
      {changes.length > 0 && <section className="ct-mm-panel"><header className="ct-mm-heading"><h3>Из чего сложилась разница NET</h3></header>
        <dl className="ct-mm-source-deltas">{changes.map(change => <div key={change.label}><dt>{change.label}</dt><dd data-color={change.amount < 0 ? 'down' : change.amount > 0 ? 'up' : undefined}>{signedMoney(change.amount)}</dd></div>)}</dl>
      </section>}
      <section className="ct-mm-panel"><header className="ct-mm-heading"><h3>Что изменилось</h3></header>
        {observations.length ? <ul className="ct-mm-signals">{observations.map(signal => <li key={signal.field} data-positive={signal.change > 0}>
          {signal.change > 0 ? <TrendingUp size={17}/> : <AlertCircle size={17}/>}
          <div><strong>{modelFields[signal.field]} · {percent(signal.change)}</strong><p>{valueLabel(signal.field, signal.previous)} → {valueLabel(signal.field, signal.current)}</p><p>{signal.check}</p></div>
        </li>)}</ul> : <p className="ct-mm-note">{account.current && account.previous ? 'Заметных изменений по основным показателям нет.' : 'Для выводов нужны данные за оба периода.'}</p>}
      </section>
      </div>
    </div>}
    {view === 'audience' && <section className="ct-mm-panel"><header className="ct-mm-heading"><div><h3>Новые и существующие подписчики</h3><p>Конверсия показывает, какая доля новых подписчиков заплатила в том же периоде, включая оплату подписки.</p></div></header>
      <ComparisonTable fields={audienceFields} account={account}/>
    </section>}
    <section className="ct-mm-panel" aria-label={view === 'prices' ? 'Цены PPV' : view === 'audience' ? 'Покупатели PPV' : 'Сравнение по дням'} aria-busy={loading}>
      <header className="ct-mm-heading"><div><h3>{view === 'prices' ? 'По каким ценам покупают PPV' : view === 'audience' ? 'Покупатели PPV' : 'Продажи по дням'}</h3><p>Транзакции OnlyMonster · GROSS</p></div><button className="ct-button" disabled={loading} onClick={() => void loadPrices()}><ChartNoAxesCombined size={15}/>{loading ? 'Загрузка…' : priceReport ? 'Обновить покупки' : view === 'prices' ? 'Показать покупки по ценам' : 'Загрузить транзакции'}</button></header>
      {error && <p className="ct-mm-notice" role="alert">{error}</p>}
      {priceReport && (view === 'prices' ? <PriceDetails report={priceReport}/> : <ModelSalesBreakdown report={priceReport} view={view}/>)}
    </section>
    <div hidden={view !== 'prices'}><ModelCampaignPrices query={modelRangeParams(range, 'model-campaigns', account.id).toString()} period={report} load={(query, signal) => getModelReport(query, signal)} errorLabel={modelErrorLabel}/></div>
  </section>;
}

function ComparisonTable({fields, account, periods}: {fields: ModelField[]; account: ModelOverview; periods?: ModelPortfolio}) {
  const daily = periods ? {label: 'Выручка за день · NET', previous: account.previous?.total_revenue == null ? null : account.previous.total_revenue / modelDayCount(periods.previous),
    current: account.current?.total_revenue == null ? null : account.current.total_revenue / modelDayCount(periods.current)} : null;
  const rows = fields.map<{label: string; current: string; previous: string; change: {text: string; color?: string}}>(field => {
    const current = account.current?.[field], previous = account.previous?.[field];
    const pps = field === 'new_fan_to_spender_conversion_percent' && current != null && previous != null ? current - previous : null;
    const change = pps === null ? changeOf(current, previous) : {text: `${pps > 0 ? '+' : ''}${number(pps)} п. п.`, color: pps > 0 ? 'up' : pps < 0 ? 'down' : undefined};
    return {label: modelFields[field], current: valueLabel(field, current), previous: valueLabel(field, previous), change};
  });
  if (daily) rows.splice(1, 0, {label: daily.label, current: omMoney(daily.current), previous: omMoney(daily.previous), change: changeOf(daily.current, daily.previous)});
  return <div className="ct-mm-scroll"><table className="ct-mm-table"><thead><tr><th>Показатель</th><th>Ранее</th><th>Сейчас</th><th>Разница</th></tr></thead><tbody>
    {rows.map(row => <tr key={row.label}><th scope="row">{row.label}</th><td>{row.previous}</td><td>{row.current}</td><td><span className="ct-mm-change" data-color={row.change.color}>{row.change.text}</span></td></tr>)}
  </tbody></table></div>;
}

function PriceDetails({report}: {report: ModelPriceReport}) {
  const [detail, setDetail] = useState<'bands' | 'exact'>('bands');
  const known = report.currentPrices.reduce((sum, row) => sum + row.gross, 0);
  const top = (field: 'count' | 'gross') => {
    const best = Math.max(...report.currentPrices.map(row => row[field]));
    const ranked = report.currentPrices.flatMap((row, i) => row[field] === best && best > 0 ? [priceBands[i].label] : []);
    return ranked.length === 1 ? ranked[0] : '—';
  };
  const rows = detail === 'exact' ? report.exactPrices.map(row => ({...row, label: omMoney(row.price)}))
    : priceBands.map((band, index) => ({...report.currentPrices[index], label: band.label, previous: report.previousPrices[index].count}));

  return <>
    {report.partial && <p className="ct-mm-notice" role="status">OnlyMonster вернул часть транзакций. Таблица показывает доступные покупки. Сравнение и график появятся после полной загрузки.</p>}
    {!!report.unknownAmounts && <p className="ct-mm-notice" role="status">Транзакции без суммы за два периода: {number(report.unknownAmounts)}. Они исключены из таблицы и графика.</p>}
    {!report.partial && known > 0 && <div className="ct-mm-price-summary"><div><span>Чаще покупают</span><strong>{top('count')}</strong></div><div><span>Больше выручки</span><strong>{top('gross')}</strong></div></div>}
    <div className="ct-mm-price-view"><div className="ct-mm-period"><button aria-pressed={detail === 'bands'} onClick={() => setDetail('bands')}>Диапазоны</button><button aria-pressed={detail === 'exact'} onClick={() => setDetail('exact')}>Точные цены</button></div>{detail === 'exact' && <span>До 15 цен по числу покупок</span>}</div>
    <div className="ct-mm-scroll"><table className="ct-mm-table ct-mm-price-table"><thead><tr><th>Цена</th><th>Покупки ранее</th><th>Покупки сейчас</th><th>Выручка сейчас</th><th>Доля выручки PPV</th></tr></thead><tbody>
      {rows.map(row => <tr key={row.label}><th scope="row">{row.label}</th><td>{report.partial ? '—' : number(row.previous)}</td><td>{number(row.count)}</td><td>{omMoney(row.gross)}</td><td>{!report.partial && known > 0 ? percent(row.gross / known * 100).replace(/^\+/, '') : '—'}</td></tr>)}
      {!rows.length && <tr><td colSpan={5}>Нет покупок с указанной суммой.</td></tr>}
    </tbody></table></div>
    <p className="ct-mm-note">В таблице учтены суммы покупок. Для конверсии нужны отправки по каждой цене. {report.pendingReturns > 0 ? `Операций с признаком возврата исключено: ${report.pendingReturns}.` : ''}</p>
  </>;
}
