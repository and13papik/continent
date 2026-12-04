import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, ChartNoAxesCombined, RefreshCw, TrendingUp, UserRound } from 'lucide-react';
import { omMoney } from '../components/OnlyMonsterOperators';
import MetricsNavigation from '../components/MetricsNavigation';
import { getKyivDateStr } from '../api/_lib/shifts';
import { modelDayCount, modelFields, modelNetChange, modelObservations, modelPpvContribution, offsetModelMonth, priceBands, revenueChanges, summarizeModelPortfolio, type ModelField, type ModelOverview, type ModelPeriod, type ModelPortfolio, type ModelPriceReport, type ModelRange } from '../modelMetrics';
import ModelSalesBreakdown from '../components/ModelSalesBreakdown';
import ModelCampaignPrices from '../components/ModelCampaignPrices';
import ModelMetricChecks from '../components/ModelMetricChecks';
import ModelAttention, { attentionDayLabel, signedAttentionMoney } from '../components/ModelAttention';
import { attentionMetricLabels, type ModelAttentionSignal } from '../modelAttention';
import './ModelMetrics.css';

const countFields = new Set<ModelField>(['spenders_count', 'new_fans_count', 'renewed_paid_fans_count', 'transactions_count', 'new_spenders_count', 'spender_transactions_avg', 'tracking_links_fans_count', 'trial_links_fans_count']);
const performanceFields: ModelField[] = ['total_revenue', 'ppv_revenue', 'subs_revenue', 'tips_revenue', 'post_revenue', 'spenders_count', 'new_fans_count', 'renewed_paid_fans_count', 'spender_revenue_avg', 'transactions_count'];
const audienceFields: ModelField[] = ['new_fans_count', 'new_spenders_count', 'new_fan_to_spender_conversion_percent', 'new_fan_revenue_avg', 'new_fans_revenue', 'existing_fans_revenue', 'spender_transactions_avg', 'tracking_links_fans_count', 'trial_links_fans_count'];
const dayLabel = (day: string) => day.slice(5).split('-').reverse().join('.');
const dateLabel = ({startDate, endDate}: ModelPeriod) => `${dayLabel(startDate)}${startDate.slice(0,4) === endDate.slice(0,4) ? '' : `.${startDate.slice(0,4)}`} – ${dayLabel(endDate)}.${endDate.slice(0, 4)}`;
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
  const query = 'toDate' in range ? new URLSearchParams({resource,mtd:'1'})
    : 'days' in range ? new URLSearchParams({resource, days: String(range.days)})
    : new URLSearchParams({resource, month: range.month, baseline: range.baseline});
  if (account) query.set('account', account);
  return query;
}

const viewPreference = 'continental:model-metrics:preferences';
const defaultRange = {days:7} as const;
const monthFormat = /^\d{4}-(0[1-9]|1[0-2])$/;
const reportTime = new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Kyiv',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
type ModelFilter = 'all' | 'drops' | 'gains' | 'missing';
const filters: {id:ModelFilter;label:string}[] = [
  {id:'all',label:'Все'},{id:'drops',label:'С просадкой'},{id:'gains',label:'В росте'},{id:'missing',label:'Нет сравнения'},
];

function rangeIssue(range: ModelRange,today: string) {
  if ('toDate' in range && today.endsWith('-01')) return 'В этом месяце пока нет завершённых дней.';
  if ('month' in range && (!monthFormat.test(range.month) || !monthFormat.test(range.baseline) || range.baseline < '2016-02'
    || range.baseline >= range.month || range.month >= today.slice(0,7))) return 'Выберите два завершённых месяца. Месяц сравнения должен быть раньше.';
  return '';
}

function savedPreference(): {account?: string; range?: ModelRange} {
  try {
    const saved = JSON.parse(localStorage.getItem(viewPreference) ?? '{}');
    const raw = saved.range;
    const range: ModelRange | undefined = raw?.days === 7 || raw?.days === 30 ? {days:raw.days}
      : raw?.toDate === true ? {toDate:true}
        : monthFormat.test(raw?.month) && monthFormat.test(raw?.baseline) ? {month:raw.month,baseline:raw.baseline} : undefined;
    return {account:typeof saved.account === 'string' ? saved.account : '',range};
  } catch { return {}; }
}

export default function ModelMetrics() {
  const [preference] = useState(savedPreference);
  const initialRange = preference.range ?? defaultRange;
  const [range, setRange] = useState<ModelRange>(initialRange);
  const [report, setReport] = useState<ModelPortfolio | null>(null);
  const [accountId, setAccountId] = useState(preference.account ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [order, setOrder] = useState<'amount' | 'drops' | 'gains'>('drops');
  const [layout, setLayout] = useState<'workspace' | 'table'>('workspace');
  const [filter,setFilter] = useState<ModelFilter>('all');
  const [attention,setAttention] = useState<{signal:ModelAttentionSignal} | null>(null);
  const abort = useRef<AbortController | null>(null);
  const detailsHeading = useRef<HTMLHeadingElement>(null);
  const today = getKyivDateStr();
  const lastMonth = offsetModelMonth(today.slice(0, 7), -1);
  const rows = [...(report?.accounts ?? [])].sort((a, b) => {
    if (order === 'amount') return (b.current?.total_revenue ?? -Infinity) - (a.current?.total_revenue ?? -Infinity);
    const left = modelNetChange(a), right = modelNetChange(b);
    return left === null ? (right === null ? 0 : 1) : right === null ? -1 : order === 'drops' ? left - right : right - left;
  });
  const filtered = rows.filter(row => {
    const change = modelNetChange(row);
    return filter === 'all' || (filter === 'missing' ? change === null : change !== null && (filter === 'drops' ? change < 0 : change > 0));
  });
  const account = filtered.find(row => row.id === accountId) ?? filtered[0];
  const summary = report ? summarizeModelPortfolio(report) : null;
  const rangeError = rangeIssue(range,today);

  useEffect(() => {
    try { localStorage.setItem(viewPreference,JSON.stringify({range,account:accountId})); } catch {}
  }, [range,accountId]);

  const load = useCallback(async (next: ModelRange) => {
    abort.current?.abort();
    const request = new AbortController();
    abort.current = request;
    setLoading(true);
    setError('');
    try {
      const result = await getModelReport<ModelPortfolio>(modelRangeParams(next, 'model-metrics'), request.signal);
      if (!request.signal.aborted) setReport(result);
    } catch (reason) {
      if (!request.signal.aborted) setError(modelErrorLabel(reason));
    } finally { if (!request.signal.aborted) setLoading(false); }
  }, []);

  useEffect(() => {
    if (!rangeIssue(initialRange,getKyivDateStr())) void load(initialRange);
    return () => abort.current?.abort();
  }, [initialRange,load]);

  function chooseRange(next: ModelRange) {
    if (modelRangeParams(next,'model-metrics').toString() === modelRangeParams(range,'model-metrics').toString()) return;
    abort.current?.abort();
    setRange(next);
    setReport(null);
    setLoading(false);
    setError('');
    setAttention(null);
    if (!('month' in next) && !rangeIssue(next,today)) void load(next);
  }

  function chooseAccount(id: string) {
    setAttention(null);
    setAccountId(id);
    requestAnimationFrame(() => {
      detailsHeading.current?.focus({preventScroll:true});
      detailsHeading.current?.scrollIntoView({block:'nearest'});
    });
  }

  function openAttention(signal: ModelAttentionSignal) {
    chooseRange(defaultRange);
    setFilter('all');
    setAccountId(signal.account.id);
    setAttention({signal});
  }

  return <div className="ct-page ct-model-metrics">
    <MetricsNavigation />
    <header className="ct-page-heading"><div><h1>Метрика моделей</h1><p>Что выросло, что просело и что проверить по каждой модели</p></div></header>
    <section className="ct-mm-panel ct-mm-toolbar" aria-label="Период метрик моделей">
      <div className="ct-mm-period" role="group" aria-label="Период">
        {([7, 30] as const).map(days => <button key={days} aria-pressed={'days' in range && days === range.days} onClick={() => chooseRange({days})}>{days} дней</button>)}
        <button type="button" aria-pressed={'toDate' in range} onClick={() => chooseRange({toDate:true})}>С начала месяца</button>
        <button aria-pressed={'month' in range} onClick={() => { if (!('month' in range)) chooseRange({month:lastMonth,baseline:offsetModelMonth(lastMonth,-1)}); }}>Месяцы</button>
      </div>
      {report ? <div className="ct-mm-period-readout">
        <span><b>Смотрим</b> {dateLabel(report.current)}</span><span><b>Сравниваем с</b> {dateLabel(report.previous)}</span>
      </div> : <p>{'month' in range ? 'Выберите месяцы и загрузите сравнение.' : 'Только завершённые дни по Киеву'}</p>}
      <button className="ct-button ct-button-primary" disabled={loading || !!rangeError} onClick={() => void load(range)}><RefreshCw size={15}/>{loading ? 'Загрузка…' : report ? 'Обновить' : 'Загрузить метрики'}</button>
      {'month' in range && <div className="ct-mm-month-inputs"><label>Месяц<input type="month" min="2016-03" max={lastMonth} value={range.month} onChange={event => {
        const month = event.target.value;
        chooseRange({...range, month, baseline: month && range.baseline >= month ? offsetModelMonth(month, -1) : range.baseline});
      }}/></label><label>Сравнить с<input type="month" min="2016-02" max={range.month ? offsetModelMonth(range.month, -1) : lastMonth} value={range.baseline} onChange={event => chooseRange({...range, baseline: event.target.value})}/></label>
      </div>}
      {rangeError && <p className="ct-mm-range-message" role="status">{rangeError}</p>}
      {report && Number.isFinite(Date.parse(report.generatedAt)) && <p className="ct-mm-range-message">OnlyFans через OnlyMonster · обновлено {reportTime.format(new Date(report.generatedAt))} · Киев</p>}
    </section>
    {error && <p className="ct-mm-notice" role="alert">{error}{report ? ' Показан предыдущий снимок.' : ''}</p>}
    {loading && !report && <p className="ct-mm-placeholder" role="status">Загружаем сводку по моделям…</p>}
    {!loading && !report && !error && <p className="ct-mm-placeholder">Загрузите метрики, чтобы сравнить продажи и подписки по моделям.</p>}
    <ModelAttention load={getModelReport} errorLabel={modelErrorLabel} onOpen={openAttention}/>
    {report && summary && <>
      <div className="ct-mm-kpis" aria-label="Итоги по моделям">
        <section className="ct-mm-panel"><span>Выручка · NET{summary.available < report.accounts.length && ` · ${summary.available} из ${report.accounts.length}`}</span><strong>{omMoney(summary.net)}</strong><small>{summary.delta == null ? 'Сравнение недоступно' : `${signedMoney(summary.delta)} к периоду сравнения`}{summary.delta != null && summary.compared < report.accounts.length && ` · ${summary.compared} из ${report.accounts.length}`}</small></section>
        <section className="ct-mm-panel"><span>Выручка за день · NET</span><strong>{omMoney(summary.daily)}</strong><small>{summary.previousDaily == null ? 'Данные за два периода недоступны' : `Ранее ${omMoney(summary.previousDaily)}`}</small></section>
        <section className="ct-mm-panel"><span>Модели с просадкой</span><strong>{summary.compared ? `${summary.drops.length} из ${summary.compared}` : '—'}</strong>
          <small>{summary.drops[0] ? `${summary.drops[0].name} · ${signedMoney(modelNetChange(summary.drops[0])!)}` : summary.compared ? 'Среди моделей с полными данными' : 'Сравнение недоступно'}</small>
          {summary.drops.length > 0 && <button type="button" className="ct-mm-text-action" onClick={() => setFilter(filter === 'drops' ? 'all' : 'drops')}>{filter === 'drops' ? 'Показать все модели' : 'Показать просадки'} <ArrowRight size={13}/></button>}
        </section>
      </div>
      <div className="ct-mm-workspace" data-layout={layout}>
      <section className="ct-mm-panel" aria-label="Сводка по моделям" aria-busy={loading}>
      <header className="ct-mm-heading ct-mm-list-heading"><div><h2>Модели</h2><p>Выберите модель, чтобы открыть разбор</p></div>
        <div className="ct-mm-list-tools"><div className="ct-mm-period" aria-label="Вид сводки"><button type="button" aria-pressed={layout === 'workspace'} onClick={() => setLayout('workspace')}>Список</button><button type="button" aria-pressed={layout === 'table'} onClick={() => setLayout('table')}>Таблица</button></div>
          <label className="ct-mm-select">Сортировка <select aria-label="Сортировка моделей" value={order} onChange={event => setOrder(event.target.value as typeof order)}><option value="amount">По выручке</option><option value="drops">Крупнейшие просадки</option><option value="gains">Наибольший рост</option></select></label></div>
      </header>
      {rows.length > 0 && <div className="ct-mm-list-filters ct-mm-period" role="group" aria-label="Какие модели показать">{filters.map(item => <button key={item.id} type="button" aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>{item.label}</button>)}</div>}
      {rows.some(row => row.error) && <p className="ct-mm-notice" role="status">У части моделей есть данные только за один период. Подробности открываются в карточке модели.</p>}
      {rows.length === 0 && <p className="ct-mm-placeholder">OnlyMonster не вернул доступных аккаунтов OnlyFans.</p>}
      {rows.length > 0 && filtered.length === 0 && <p className="ct-mm-note">Моделей по этому фильтру нет.</p>}
      {filtered.length > 0 && layout === 'workspace' && <ul className="ct-mm-model-list">{filtered.map(row => {
        const delta = modelNetChange(row);
        const change = changeOf(row.current?.total_revenue,row.previous?.total_revenue);
        return <li key={row.id}><button type="button" aria-label={row.name} aria-pressed={account?.id === row.id} onClick={() => chooseAccount(row.id)}>
          <ModelAvatar model={row}/><span className="ct-mm-row-name">{row.name}</span><span className="ct-mm-row-net"><strong>{omMoney(row.current?.total_revenue)}</strong><small data-color={change.color}>{delta == null ? 'Нет сравнения' : signedMoney(delta)}</small></span>
        </button></li>;
      })}</ul>}
      {filtered.length > 0 && layout === 'table' && <div className="ct-mm-scroll"><table className="ct-mm-table ct-mm-portfolio">
        <thead><tr><th>Модель</th><th>Выручка</th><th>Изменение NET</th><th>PPV</th><th>Подписки</th><th>Покупатели</th></tr></thead>
        <tbody>{filtered.map(row => {
          const change = changeOf(row.current?.total_revenue, row.previous?.total_revenue);
          const delta = modelNetChange(row);
          return <tr key={row.id} data-selected={account?.id === row.id}><th scope="row"><button className="ct-mm-model" onClick={() => chooseAccount(row.id)} aria-pressed={account?.id === row.id}><ModelAvatar model={row}/><span>{row.name}</span></button></th>
            <td>{omMoney(row.current?.total_revenue)}</td><td className="ct-mm-delta">{delta === null ? '—' : signedMoney(delta)} <span className="ct-mm-change" data-color={delta == null || delta === 0 ? undefined : delta > 0 ? 'up' : 'down'}>{change.text}</span></td><td>{omMoney(row.current?.ppv_revenue)}</td><td>{omMoney(row.current?.subs_revenue)}</td><td>{number(row.current?.spenders_count)}</td></tr>;
        })}</tbody>
      </table></div>}
    </section>
    {account && <ModelDetail key={`${account.id}:${report.current.startDate}:${report.current.endDate}:${report.previous.startDate}`} account={account} accounts={report.accounts} report={report} range={range} headingRef={detailsHeading}
      attention={attention?.signal.account.id === account.id ? attention : null}/>}
    </div></>}
  </div>;
}

function ModelAvatar({model}: {model: ModelOverview}) {
  return <span className="ct-mm-avatar"><UserRound size={15}/>{model.avatar && <img src={model.avatar} alt="" loading="lazy" referrerPolicy="no-referrer" onError={event => {event.currentTarget.style.display = 'none';}}/>}</span>;
}

function ModelDetail({ account, accounts, report, range, headingRef, attention }: {
  account: ModelOverview; accounts: ModelOverview[]; report: ModelPortfolio; range: ModelRange; headingRef: React.Ref<HTMLHeadingElement>;
  attention: {signal:ModelAttentionSignal} | null;
}) {
  const [view, setView] = useState<'summary' | 'overview' | 'audience' | 'prices' | 'checks'>('summary');
  const [priceView, setPriceView] = useState<'purchases' | 'campaigns'>('purchases');
  const [checkDraft, setCheckDraft] = useState<{title:string; plan:string} | null>(null);
  const [priceReport, setPriceReport] = useState<ModelPriceReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const attentionFocus = useRef<HTMLElement>(null);
  const [attentionDate,setAttentionDate] = useState<string | null>(attention?.signal.days.at(-1)?.date ?? null);
  const attentionDay = attention?.signal.days.find(day => day.date === attentionDate);
  const observations = account.current && account.previous ? modelObservations(account.current, account.previous) : [];
  const changes = account.current && account.previous ? revenueChanges(account.current, account.previous) : [];
  const views = [
    {id:'summary',name:'Коротко',description:'Главное по модели'},
    {id:'overview',name:'Динамика',description:'Выручка по дням и причины изменений PPV'},
    {id:'audience',name:'Аудитория',description:'Подписчики и повторные покупки'},
    {id:'prices',name:'Цены и рассылки',description:'Цены покупок и эффективность отправок'},
    {id:'checks',name:'Проверки',description:'Журнал экспериментов и их результаты'},
  ] as const;
  const delta = modelNetChange(account);
  const change = changeOf(account.current?.total_revenue,account.previous?.total_revenue);
  const mainDriver = changes.find(row => delta !== null && Math.sign(row.amount) === Math.sign(delta));
  const counterDriver = changes.find(row => delta !== null && delta !== 0 && Math.sign(row.amount) === -Math.sign(delta));
  const mainSignal = mainDriver ? observations.find(signal => modelFields[signal.field] === mainDriver.label) : undefined;
  const peak = Math.max(1,...changes.map(row => Math.abs(row.amount)));
  const ppv = priceReport && modelPpvContribution(priceReport);
  const daysNow = modelDayCount(report.current), daysBefore = modelDayCount(report.previous);
  const dailyNow = account.current?.total_revenue == null ? null : account.current.total_revenue/daysNow;
  const dailyBefore = account.previous?.total_revenue == null ? null : account.previous.total_revenue/daysBefore;
  const rateChangedDirection = delta !== null && delta !== 0 && dailyNow != null && dailyBefore != null
    && daysNow !== daysBefore && Math.sign(delta) === -Math.sign(dailyNow-dailyBefore);

  async function loadPrices() {
    abort.current?.abort();
    const request = new AbortController();
    abort.current = request;
    setLoading(true);
    setError('');
    try {
      const query = modelRangeParams(range, 'model-prices', account.id);
      const result = await getModelReport<ModelPriceReport>(query, request.signal);
      if (result.current.endDate !== report.current.endDate || result.previous.endDate !== report.previous.endDate) throw Error('Начался новый отчётный день. Обновите сводку и снова откройте цены.');
      if (!request.signal.aborted) setPriceReport(result);
    } catch (reason) {
      if (!request.signal.aborted) setError(modelErrorLabel(reason));
    } finally {
      if (abort.current === request) abort.current = null;
      if (!request.signal.aborted) setLoading(false);
    }
  }

  function prepareCheck(mode: 'signal' | 'price' | 'ppv' | 'attention') {
    const compared = `${dateLabel(report.current)} к ${dateLabel(report.previous)}`;
    const signal = ppv && [...ppv.factors].sort((a,b) => Math.abs(b.amount)-Math.abs(a.amount))
      .find(row => row.amount !== 0 && Math.sign(row.amount) === Math.sign(ppv.delta));
    if (mode === 'attention' && attention) {
      const signal = attention.signal;
      const days = signal.days.map(day => `${attentionDayLabel(day.date)}: ${omMoney(day.actual)} при обычных ${omMoney(day.typical)}`).join(', ');
      setCheckDraft({title:`Разобрать сигнал · ${attentionMetricLabels[signal.metric]}`,
        plan:`${days}. Отклонение ${signedAttentionMoney(signal.impact)} до комиссии. Проверить, что изменилось в продажах и отправках в эти дни.`});
    } else if (mode === 'price') {
      setCheckDraft({title:'Сравнить две цены одного предложения',plan:'Сопоставить две группы получателей и сравнить выручку на 100 отправок через 24 и 72 часа.'});
    } else if (mode === 'ppv' && ppv && signal) {
      setCheckDraft({title:`Проверить продажи PPV · ${ppvFactorText[signal.key].title}`,
        plan:`${compared}. Выручка PPV до комиссии изменилась на ${signedMoney(ppv.delta)}. ${ppvFactorText[signal.key].next}`});
    } else {
      setCheckDraft({title:mainDriver ? `Проверить изменение · ${mainDriver.label}` : 'Проверить изменение выручки',
        plan:`${compared}. ${mainDriver ? `Вклад источника «${mainDriver.label}» ${signedMoney(mainDriver.amount)}. ` : ''}${mainSignal?.check ?? 'Сверить дневную динамику и объём покупок за выбранные периоды.'}`});
    }
    setView('checks');
  }

  function showReport(next: typeof view, prices = priceView) {
    setView(next);
    if (next === 'prices') setPriceView(prices);
    if ((next === 'overview' || next === 'audience' || (next === 'prices' && prices === 'purchases')) && !abort.current && !priceReport) void loadPrices();
  }

  useEffect(() => {
    if (!attention) return;
    setAttentionDate(attention.signal.days.at(-1)?.date ?? null);
    showReport('overview');
    const frame = requestAnimationFrame(() => {
      attentionFocus.current?.focus({preventScroll:true});
      attentionFocus.current?.scrollIntoView({block:'nearest'});
    });
    return () => cancelAnimationFrame(frame);
  }, [attention]);

  return <section className="ct-mm-detail" aria-labelledby="model-insights-heading">
    <div className="ct-mm-panel ct-mm-inspector">
      <header className="ct-mm-model-title"><ModelAvatar model={account}/><div><h2 id="model-insights-heading" ref={headingRef} tabIndex={-1}>{account.name}</h2><p>{dateLabel(report.current)} к {dateLabel(report.previous)}</p></div>
        <div className="ct-mm-inspector-net"><small>После комиссии</small><strong>{omMoney(account.current?.total_revenue)}</strong><span className="ct-mm-change" data-color={change.color}>{delta == null ? 'Изменение недоступно' : `${signedMoney(delta)} · ${change.text}`}</span></div>
      </header>
      <div className="ct-mm-period ct-mm-detail-tabs" role="group" aria-label="Разделы статистики модели">{views.map(tab => <button type="button" key={tab.id} aria-pressed={view === tab.id} onClick={() => showReport(tab.id)}>{tab.name}</button>)}</div>
      {view === 'summary' && <div className="ct-mm-inspector-body">
        <div className="ct-mm-main-signal" data-color={mainDriver?.amount && mainDriver.amount > 0 ? 'up' : undefined}>
          <strong>{mainDriver ? `${mainDriver.amount < 0 ? 'Главная просадка' : 'Главный вклад в рост'} · ${mainDriver.label} · ${signedMoney(mainDriver.amount)}`
            : delta === 0 ? 'Общая выручка осталась на прежнем уровне' : delta == null ? 'Для сравнения нужны данные за оба периода' : `Выручка изменилась на ${signedMoney(delta)}`}</strong>
          {counterDriver && <p>{delta! < 0 ? 'Часть просадки компенсировали' : 'Часть роста перекрыли'} {counterDriver.label.toLowerCase()} · {signedMoney(counterDriver.amount)}.</p>}
          {rateChangedDirection && <p>В пересчёте на день: {omMoney(dailyBefore)} → {omMoney(dailyNow)}. В периодах {daysBefore} и {daysNow} дней.</p>}
          {mainSignal && <p>{mainSignal.check}</p>}
        </div>
        <div className="ct-mm-quick-links" aria-label="Куда перейти">
          <button type="button" aria-label="Разрез по дням" onClick={() => showReport('overview')}><strong>Разрез по дням</strong><span>Когда изменилась выручка</span><ArrowRight size={14}/></button>
          <button type="button" aria-label="Открыть отчёт по аудитории" onClick={() => showReport('audience')}><strong>Кто покупает</strong><span>Новые и повторные покупатели</span><ArrowRight size={14}/></button>
          <button type="button" aria-label="Открыть цены покупок" onClick={() => showReport('prices','purchases')}><strong>По каким ценам покупают</strong><span>Фактические покупки PPV</span><ArrowRight size={14}/></button>
          <button type="button" aria-label="Открыть эффективность рассылок" onClick={() => showReport('prices','campaigns')}><strong>Как сработали рассылки</strong><span>Отправки, открытия и покупки</span><ArrowRight size={14}/></button>
        </div>
        <div className="ct-mm-actions"><button type="button" className="ct-button ct-button-primary" onClick={() => prepareCheck('signal')}>Создать проверку</button></div>
      </div>}
      {view !== 'summary' && <p className="ct-mm-view-description">{views.find(tab => tab.id === view)?.description}</p>}
    </div>
    {account.error && <p className="ct-mm-notice" role="status">{account.error}</p>}
    {view === 'audience' && <section className="ct-mm-panel"><header className="ct-mm-heading"><div><h3>Новые и существующие подписчики</h3><p>Конверсия показывает, какая доля новых подписчиков заплатила в том же периоде, включая оплату подписки.</p></div></header>
      <ComparisonTable fields={audienceFields} account={account}/>
    </section>}
    {view === 'checks' && <ModelMetricChecks account={account} accounts={accounts} suggestion={checkDraft} clearSuggestion={() => setCheckDraft(null)}/>}
    {view === 'prices' && <div className="ct-mm-period ct-mm-price-tabs" role="group" aria-label="Вид отчёта о ценах">
      <button type="button" aria-pressed={priceView === 'purchases'} onClick={() => showReport('prices','purchases')}>Покупки PPV</button>
      <button type="button" aria-pressed={priceView === 'campaigns'} onClick={() => showReport('prices','campaigns')}>Рассылки</button>
    </div>}
    {view === 'overview' && attention && <section ref={attentionFocus} tabIndex={-1} className="ct-mm-panel" aria-label="Дни из сигнала">
      <header className="ct-mm-heading"><div><h3>Дни из сигнала</h3><p>{attentionMetricLabels[attention.signal.metric]} · сравнение с теми же днями недели · до комиссии</p></div>
        <strong className="ct-mm-change" data-color={attention.signal.direction}>{signedAttentionMoney(attention.signal.impact)}</strong></header>
      <div className="ct-mm-scroll"><table className="ct-mm-table ct-mm-attention-days"><thead><tr><th>День</th><th>Факт</th><th>Обычно</th><th>Разница</th></tr></thead>
        <tbody>{attention.signal.days.map(day => <tr key={day.date} data-selected={attentionDate === day.date}>
          <th scope="row"><button type="button" className="ct-mm-text-action" aria-pressed={attentionDate === day.date} onClick={() => setAttentionDate(day.date)}>{attentionDayLabel(day.date)}</button></th>
          <td>{omMoney(day.actual)}</td><td>{omMoney(day.typical)}</td><td>{signedAttentionMoney(day.actual-day.typical)}</td>
        </tr>)}</tbody></table></div>
      <p className="ct-mm-note">Нажмите на дату, чтобы выделить день на графике продаж.</p>
      {attentionDay && <details className="ct-mm-attention-baseline"><summary>Из чего сложился обычный уровень за {attentionDayLabel(attentionDay.date)}</summary>
        <ul>{attentionDay.history.map(day => <li key={day.date}><span>{attentionDayLabel(day.date)}</span><strong>{omMoney(day.value)}</strong></li>)}</ul>
      </details>}
      <div className="ct-mm-attention-actions"><button type="button" className="ct-button" onClick={() => prepareCheck('attention')}>Создать проверку по сигналу</button></div>
    </section>}
    {view === 'overview' && ppv && <PpvBreakdown data={ppv} onCheck={() => prepareCheck('ppv')}/>}
    {(view === 'overview' || view === 'audience' || (view === 'prices' && priceView === 'purchases')) && <section className="ct-mm-panel" aria-label={view === 'prices' ? 'Цены PPV' : view === 'audience' ? 'Покупатели PPV' : 'Сравнение по дням'} aria-busy={loading}>
      <header className="ct-mm-heading"><div><h3>{view === 'prices' ? 'По каким ценам покупают PPV' : view === 'audience' ? 'Покупатели PPV' : 'Продажи по дням'}</h3><p>Фактические покупки · суммы до комиссии (GROSS){priceReport && Number.isFinite(Date.parse(priceReport.generatedAt)) && ` · ${reportTime.format(new Date(priceReport.generatedAt))}`}</p></div><button className="ct-button" disabled={loading} onClick={() => void loadPrices()}><ChartNoAxesCombined size={15}/>{loading ? 'Загрузка…' : priceReport ? 'Обновить покупки' : 'Загрузить покупки'}</button></header>
      {error && <p className="ct-mm-notice" role="alert">{error}</p>}
      {view === 'overview' && priceReport && !ppv && <p className="ct-mm-note">Разбор PPV требует полных транзакций с суммами за оба периода.</p>}
      {priceReport && (view === 'prices' ? <PriceDetails report={priceReport}/> : <ModelSalesBreakdown report={priceReport} view={view}
        focus={view === 'overview' && attention && attentionDate ? {date:attentionDate,metric:attention.signal.metric} : undefined}/>)}
    </section>}
    {view === 'overview' && <>
      {changes.length > 0 && <section className="ct-mm-panel"><header className="ct-mm-heading"><h3>Из чего сложилась разница NET</h3></header>
        <dl className="ct-mm-impact ct-mm-source-impact">{changes.map(row => <div key={row.label} data-color={row.amount === 0 ? undefined : row.amount < 0 ? 'down' : 'up'}><dt>{row.label}</dt>
          <dd><span className="ct-mm-impact-track" aria-hidden="true"><i style={{width:`${Math.abs(row.amount)/peak*46}%`}}/></span><strong>{signedMoney(row.amount)}</strong></dd></div>)}</dl>
      </section>}
      <div className="ct-mm-detail-grid">
        <section className="ct-mm-panel"><header className="ct-mm-heading"><h3>Сравнение периодов</h3></header><ComparisonTable fields={performanceFields} account={account} periods={report}/></section>
        <section className="ct-mm-panel"><header className="ct-mm-heading"><h3>Что изменилось</h3></header>
          {observations.length ? <ul className="ct-mm-signals">{observations.map(signal => <li key={signal.field} data-positive={signal.change > 0}>
            {signal.change > 0 ? <TrendingUp size={17}/> : <AlertCircle size={17}/>}
            <div><strong>{modelFields[signal.field]} · {percent(signal.change)}</strong><p>{valueLabel(signal.field, signal.previous)} → {valueLabel(signal.field, signal.current)}</p><p>{signal.check}</p></div>
          </li>)}</ul> : <p className="ct-mm-note">{account.current && account.previous ? 'Заметных изменений по основным показателям нет.' : 'Для выводов нужны данные за оба периода.'}</p>}
        </section>
      </div>
    </>}
    <div hidden={view !== 'prices' || priceView !== 'campaigns'}><ModelCampaignPrices query={modelRangeParams(range, 'model-campaigns', account.id).toString()} period={report} load={getModelReport} loadMass={getModelReport} errorLabel={modelErrorLabel} onCheck={() => prepareCheck('price')}/></div>
  </section>;
}

const ppvFactorText = {
  buyers:{title:'Число покупателей',next:'Сравните число покупателей и конверсию новых подписчиков.'},
  frequency:{title:'Покупок на покупателя',next:'Сравните долю повторных покупателей и объём повторных предложений.'},
  count:{title:'Число покупок',next:'Проверьте дни с наибольшим изменением и число отправок платных предложений.'},
  check:{title:'Средняя цена покупки',next:'Посмотрите, какие ценовые диапазоны принесли больше выручки.'},
  activity:{title:'Появление или исчезновение покупок',next:'Проверьте, в какие дни были покупки и в какие дни отправлялись предложения.'},
};

function PpvBreakdown({data,onCheck}: {data:NonNullable<ReturnType<typeof modelPpvContribution>>;onCheck:() => void}) {
  const ordered = [...data.factors].sort((a,b) => Math.abs(b.amount)-Math.abs(a.amount));
  const signal = ordered.find(row => row.amount !== 0 && Math.sign(row.amount) === Math.sign(data.delta));
  const value = (period: typeof data.current, key: typeof ordered[number]['key']) => {
    if (key === 'activity') return number(period.count);
    return key === 'check' ? omMoney(period.check) : number(period[key]);
  };
  return <section className="ct-mm-panel" aria-label="Разбор изменения выручки PPV">
    <header className="ct-mm-heading">
      <div><h3>Почему изменилась выручка от PPV</h3><p>Платные сообщения · суммы до комиссии (GROSS)</p></div>
      <strong className="ct-mm-change" data-color={data.delta === 0 ? undefined : data.delta > 0 ? 'up' : 'down'}>{signedMoney(data.delta)}</strong>
    </header>
    <p className="ct-mm-note ct-mm-ppv-context">Ранее {omMoney(data.previous.gross)} при {number(data.previous.count)} покупках. Сейчас {omMoney(data.current.gross)} при {number(data.current.count)} покупках.</p>
    {ordered.length > 0 && <div className="ct-mm-scroll"><table className="ct-mm-table ct-mm-factor-table">
      <thead><tr><th>Фактор</th><th>Ранее</th><th>Сейчас</th><th>Вклад в выручку</th></tr></thead>
      <tbody>{ordered.map(row => <tr key={row.key}><th scope="row">{ppvFactorText[row.key].title}</th>
        <td>{value(data.previous,row.key)}</td><td>{value(data.current,row.key)}</td><td><span className="ct-mm-change" data-color={row.amount === 0 ? undefined : row.amount > 0 ? 'up' : 'down'}>{signedMoney(row.amount)}</span></td></tr>)}</tbody>
    </table></div>}
    {data.smallSample && <p className="ct-mm-note">В одном из периодов меньше 10 покупок. Сделайте вывод после большей выборки.</p>}
    {signal && <div className="ct-mm-ppv-next"><p>{ppvFactorText[signal.key].next}</p><button type="button" className="ct-button" onClick={onCheck}>Добавить в проверки</button></div>}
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
