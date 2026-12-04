import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { omMoney } from './OnlyMonsterOperators';
import { mergeCampaignCounts, sortCampaignPrices, type CampaignCounts, type CampaignPeriod, type CampaignPrice, type CampaignSource, type MassCampaignEntry, type MassCampaignExclusion, type MassCampaignPage, type ModelCampaignReport, type ModelPortfolio } from '../modelMetrics';

const count = (value?: number | null) => value == null ? '—' : value.toLocaleString('ru-RU');
const rate = (value: number | null) => value === null ? '—' : `${value.toLocaleString('ru-RU', {maximumFractionDigits: 1})}%`;
const ratio = (item: CampaignCounts | null, kind: 'opened' | 'purchased') => item?.sent && item[kind] != null ? item[kind] / item.sent * 100 : null;
const grossPer100 = (item: CampaignCounts | null) => item?.sent ? item.gross/item.sent*100 : null;

const periods = ['current','previous'] as const;
const periodLabels = {current:'Основной период',previous:'Период сравнения'};
const pageDate = new Intl.DateTimeFormat('ru-RU', {timeZone:'Europe/Kyiv', day:'numeric', month:'long'});
type History = {
  entries: Map<string, MassCampaignEntry>;
  excluded: Map<string, MassCampaignExclusion['reason']>;
  cursor?: string | null;
  partial: boolean;
  error?: string;
};

function emptyHistory(): History {
  return {entries:new Map(),excluded:new Map(),partial:false};
}

function historyCoverage(window: History) {
  const excluded = {free:0,price:0,delivery:0,statistics:0};
  for (const reason of window.excluded.values()) excluded[reason]++;
  let recalled = 0;
  for (const entry of window.entries.values()) if (entry.recalled) recalled++;
  return {paid:window.entries.size,recalled,...excluded};
}

function summarizeHistory(history: Record<CampaignPeriod,History>) {
  const grouped = new Map<number, CampaignPrice>();
  for (const range of periods) {
    for (const {price,counts} of history[range].entries.values()) {
      const row = grouped.get(price) ?? {price,current:null,previous:null};
      row[range] = mergeCampaignCounts(row[range],counts);
      grouped.set(price,row);
    }
  }
  const windows = periods.map(range => history[range]);
  return {
    rows:sortCampaignPrices([...grouped.values()]),
    partial:windows.some(window => window.cursor !== null || window.partial),
    error:[...new Set(windows.flatMap(window => window.error ? [window.error] : []))].join(' ') || undefined,
    coverage:{current:historyCoverage(history.current),previous:historyCoverage(history.previous)},
  };
}

export default function ModelCampaignPrices({query, period, load, loadMass, errorLabel, onCheck}: {
  query: string; period: ModelPortfolio; load: (query: URLSearchParams, signal: AbortSignal) => Promise<ModelCampaignReport>;
  loadMass: (query: URLSearchParams, signal: AbortSignal) => Promise<MassCampaignPage>;
  errorLabel: (error: unknown) => string;
  onCheck?: () => void;
}) {
  const [mass, setMass] = useState<ReturnType<typeof summarizeHistory> | null>(null);
  const [first, setFirst] = useState<CampaignSource | null>(null);
  const [kind, setKind] = useState<'mass' | 'first'>('mass');
  const [sort,setSort] = useState<'sent' | 'purchases' | 'gross'>('sent');
  const [busy, setBusy] = useState(false);
  const history = useRef({current:emptyHistory(),previous:emptyHistory()});
  const [progress,setProgress] = useState({current:'',previous:''});
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const source = kind === 'mass' ? mass : first;
  const cover = kind === 'mass' ? mass?.coverage : undefined;
  const hasHistory = cover && periods.some(range => Object.values(cover[range]).some(value => value > 0));
  const resumable = mass !== null && periods.some(range => history.current[range].cursor !== null);
  const measure = kind === 'mass' ? 'opened' : 'purchased';
  const comparable = (source?.rows ?? []).filter(row => row.current && row.current.sent >= 100 && row.current.campaigns >= 2);
  const eligible = comparable.flatMap(row => {
    const observed = ratio(row.current, measure);
    return observed !== null ? [{price:row.price,observed}] : [];
  }).sort((a, b) => b.observed - a.observed);
  const highest = eligible[0], lowest = eligible.at(-1);
  const showRanking = !source?.partial && highest && lowest && highest.observed > lowest.observed;
  const grossRanking = comparable.map(row => ({price:row.price,value:grossPer100(row.current) ?? 0}))
    .sort((a,b) => b.value-a.value);
  const leader = !source?.partial && grossRanking.length >= 2 && grossRanking[0].value-grossRanking[1].value >= .01 ? grossRanking[0] : null;
  const orderedRows = [...(source?.rows ?? [])];
  if (sort === 'purchases') orderedRows.sort((a,b) => (ratio(b.current,'purchased') ?? -1)-(ratio(a.current,'purchased') ?? -1));
  if (sort === 'gross') orderedRows.sort((a,b) => (grossPer100(b.current) ?? -1)-(grossPer100(a.current) ?? -1));
  const canConfigureKey = /(?:mass_messages\.view|Ключ OnlyMonster|API-ключ OnlyMonster)/i.test(source?.error || '');

  function showHistory() {
    setMass(summarizeHistory(history.current));
    const status = (range: CampaignPeriod) => {
      const window = history.current[range];
      if (window.cursor) return `до ${pageDate.format(new Date(window.cursor))}`;
      if (window.cursor === null) return window.error ? 'неполные данные' : 'проверен';
      return 'загрузка';
    };
    setProgress({current:status('current'),previous:status('previous')});
  }

  async function fetchHistory(range: CampaignPeriod, signal: AbortSignal) {
    const window = history.current[range];
    if (window.cursor === null) return;
    window.error = undefined;
    try {
      for (let pages = 0; pages < 64; pages++) {
        const params = new URLSearchParams(query);
        params.set('campaignView',`${range}-mass`);
        if (window.cursor) params.set('cursor',window.cursor);
        const result = await loadMass(params,signal);
        if (signal.aborted) return;
        if (result.period.startDate !== period[range].startDate || result.period.endDate !== period[range].endDate) {
          window.cursor = null;
          window.partial = true;
          window.error = 'Отчётный период обновился. Загрузите сводку ещё раз.';
          break;
        }
        for (const row of result.entries) {
          if (!window.entries.has(row.key)) window.entries.set(row.key,row);
          window.excluded.delete(row.key);
        }
        for (const {key,reason} of result.excluded ?? []) {
          if (!window.entries.has(key)) window.excluded.set(key,reason);
        }
        window.cursor = result.next;
        window.error = result.error;
        if (result.retryable) break;
        window.partial ||= result.partial;
        showHistory();
        if (!window.cursor) return;
      }
    } catch (reason) {
      if (!signal.aborted) window.error = errorLabel(reason);
    }
    if (!signal.aborted) showHistory();
  }

  async function fetchCampaigns() {
    if (active.current) return;
    const request = new AbortController(); active.current = request;
    if (!resumable) {
      history.current = {current:emptyHistory(),previous:emptyHistory()};
      setFirst(null);
    }
    const shouldLoadFirst = !resumable || !first;
    setBusy(true);
    showHistory();
    const fetchFirst = async () => {
      try {
        const params = new URLSearchParams(query);
        params.set('campaignView','first');
        const result = await load(params, request.signal);
        if (result.current.endDate !== period.current.endDate || result.previous.endDate !== period.previous.endDate) throw Error('Отчётный период обновился. Загрузите сводку ещё раз.');
        if (!request.signal.aborted) setFirst(result.first);
      } catch (reason) {
        if (!request.signal.aborted) setFirst({rows:[],partial:true,error:errorLabel(reason)});
      }
    };
    try {
      await Promise.all([...periods.map(range => fetchHistory(range,request.signal)), ...(shouldLoadFirst ? [fetchFirst()] : [])]);
    } finally {
      active.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  function renderCampaign(row: CampaignPrice) {
    const views = ratio(row.current, 'opened'), purchases = ratio(row.current, 'purchased');
    const earlier = ratio(row.previous, measure);
    const revenue = grossPer100(row.current);
    return <tr key={row.price}><th scope="row">{omMoney(row.price)}</th><td>{count(row.current?.campaigns)}</td><td>{count(row.current?.sent)}</td>
      {kind === 'mass' && <td>{count(row.current?.opened)} · {rate(views)}</td>}
      <td>{count(row.current?.purchased)} · {rate(purchases)}</td><td>{omMoney(revenue)}</td><td>{source?.partial ? '—' : rate(earlier)}</td>
      {kind === 'mass' && <td>{source?.partial ? '—' : rate(ratio(row.previous,'purchased'))}</td>}
      <td>{source?.partial ? '—' : omMoney(grossPer100(row.previous))}</td></tr>;
  }

  return <section className="ct-mm-panel" aria-label="Эффективность рассылок по ценам" aria-busy={busy}>
    <header className="ct-mm-heading"><div><h3>Эффективность рассылок по ценам</h3><p>Сколько открыли и купили после отправки. Счётчики на момент загрузки.</p></div><button className="ct-button" disabled={busy} onClick={() => void fetchCampaigns()}>{busy ? 'Загрузка…' : resumable ? 'Продолжить загрузку' : mass ? 'Обновить рассылки' : 'Загрузить рассылки'}</button></header>
    {mass && <>
      <div className="ct-mm-price-view"><div className="ct-mm-period"><button aria-pressed={kind === 'mass'} onClick={() => setKind('mass')}>Обычные рассылки</button><button aria-pressed={kind === 'first'} onClick={() => setKind('first')}>Первое сообщение</button></div></div>
      {kind === 'mass' && busy && <p className="ct-mm-note" role="status">Основной период · {progress.current}. Период сравнения · {progress.previous}.</p>}
      {kind === 'first' && busy && !first && <p className="ct-mm-note" role="status">Загружаем статистику первого сообщения…</p>}
    </>}
    {source && <>
      {source.partial && (!busy || kind === 'first') && <p className="ct-mm-notice" role="status">{source.error || 'История загружена частично. Показаны доступные записи.'}</p>}
      {hasHistory && cover && <div className="ct-mm-price-summary ct-mm-campaign-coverage" aria-label="Какие рассылки учтены">
        {periods.map(range => {
          const stats = cover[range];
          const details = [
            stats.recalled ? `Отозвано из платных · ${count(stats.recalled)}` : '',
            stats.price ? `Цена неизвестна · ${count(stats.price)}` : '',
            stats.delivery ? `Отправка не подтверждена · ${count(stats.delivery)}` : '',
            stats.statistics ? `Счётчики недоступны · ${count(stats.statistics)}` : '',
          ].filter(Boolean);
          return <div key={range}>
            <span>{periodLabels[range]}</span>
            <strong>Платные с данными · {count(stats.paid)} <span aria-hidden="true">/</span> Бесплатные · {count(stats.free)}</strong>
            {details.length > 0 && <span>{details.join('  •  ')}</span>}
          </div>;
        })}
      </div>}
      {showRanking && <div className="ct-mm-price-summary"><div><span>{kind === 'mass' ? 'Чаще открывали' : 'Чаще покупали'}</span><strong>{omMoney(highest.price)} · {rate(highest.observed)}</strong></div><div><span>{kind === 'mass' ? 'Реже открывали' : 'Реже покупали'}</span><strong>{omMoney(lowest.price)} · {rate(lowest.observed)}</strong></div></div>}
      {leader && <p className="ct-mm-note"><strong>{omMoney(leader.price)}</strong> принесла больше всего на 100 отправок среди цен с достаточным объёмом · <strong>{omMoney(leader.value)}</strong> до комиссии.</p>}
      {orderedRows.length > 0 ? <>
        <div className="ct-mm-price-view"><label className="ct-mm-select">Сортировка <select aria-label="Сортировка рассылок" value={sort} onChange={event => setSort(event.target.value as typeof sort)}>
          <option value="sent">По отправкам</option><option value="purchases">По доле покупок</option><option value="gross">По выручке на 100 отправок</option>
        </select></label></div>
        <div className="ct-mm-scroll ct-mm-campaign-scroll"><table className="ct-mm-table ct-mm-price-table"><thead><tr><th>Цена</th><th>Кампании</th><th>Отправлено</th>{kind === 'mass' && <th>Открыто</th>}<th>Куплено</th><th>GROSS / 100 отправок</th><th>{kind === 'mass' ? 'Открытия ранее' : 'Покупки ранее'}</th>{kind === 'mass' && <th>Покупки ранее</th>}<th>GROSS / 100 ранее</th></tr></thead><tbody>{orderedRows.map(renderCampaign)}</tbody></table></div>
      </>
        : !source.partial && <p className="ct-mm-note">{kind === 'first' ? 'За эти периоды нет завершённых кампаний с платным первым сообщением.'
          : hasHistory ? 'В таблицу по ценам входят платные рассылки с известной ценой и счётчиками отправки.'
            : 'OnlyMonster не вернул обычных рассылок за выбранные периоды.'}</p>}
      {source.rows.length > 0 && <p className="ct-mm-note">{kind === 'first' ? 'В отчёте только первый платный шаг приоритетной рассылки. Доля покупок рассчитана от отправок.' : 'Доли открытий и покупок рассчитаны от отправок. Отозванные кампании учитываются при наличии счётчиков.'} Для рейтинга цены нужно от 100 отправок и двух кампаний.</p>}
    </>}
    {canConfigureKey && <Link className="ct-button" to="/settings">Настроить ключ OnlyMonster</Link>}
    {source && onCheck && source.rows.length > 0 && <div className="ct-mm-campaign-actions"><button type="button" className="ct-button" onClick={onCheck}>Запланировать проверку цены</button></div>}
  </section>;
}
