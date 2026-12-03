import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { omMoney } from './OnlyMonsterOperators';
import type { CampaignCounts, CampaignPrice, ModelCampaignReport, ModelPortfolio } from '../modelMetrics';

const count = (value?: number | null) => value == null ? '—' : value.toLocaleString('ru-RU');
const rate = (value: number | null) => value === null ? '—' : `${value.toLocaleString('ru-RU', {maximumFractionDigits: 1})}%`;
const ratio = (item: CampaignCounts | null, kind: 'opened' | 'purchased') => item?.sent && item[kind] != null ? item[kind] / item.sent * 100 : null;

export default function ModelCampaignPrices({query, period, load, errorLabel}: {
  query: string; period: ModelPortfolio; load: (query: URLSearchParams, signal: AbortSignal) => Promise<ModelCampaignReport>;
  errorLabel: (error: unknown) => string;
}) {
  const [report, setReport] = useState<ModelCampaignReport | null>(null);
  const [kind, setKind] = useState<'mass' | 'first'>('mass');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const source = report?.[kind];
  const measure = kind === 'mass' ? 'opened' : 'purchased';
  const eligible = (source?.rows ?? []).flatMap(row => {
    const observed = ratio(row.current, measure);
    return row.current && row.current.sent >= 100 && row.current.campaigns >= 2 && observed !== null ? [{price: row.price, observed}] : [];
  }).sort((a, b) => b.observed - a.observed);
  const highest = eligible[0], lowest = eligible.at(-1);
  const showRanking = !source?.partial && highest && lowest && highest.observed > lowest.observed;
  const canConfigureKey = /(?:mass_messages\.view|Ключ OnlyMonster|API-ключ OnlyMonster)/i.test(source?.error || error);

  async function fetchCampaigns() {
    const request = new AbortController(); active.current = request;
    setBusy(true);setError('');
    try {
      const result = await load(new URLSearchParams(query), request.signal);
      if (result.current.endDate !== period.current.endDate || result.previous.endDate !== period.previous.endDate) throw Error('Отчётный период обновился. Загрузите сводку ещё раз.');
      if (!request.signal.aborted) setReport(result);
    } catch (reason) {
      if (!request.signal.aborted) setError(errorLabel(reason));
    } finally { if (!request.signal.aborted) setBusy(false); }
  }

  function renderCampaign(row: CampaignPrice) {
    const views = ratio(row.current, 'opened'), purchases = ratio(row.current, 'purchased');
    const earlier = ratio(row.previous, measure);
    const revenue = row.current?.sent ? row.current.gross / row.current.sent * 100 : null;
    return <tr key={row.price}><th scope="row">{omMoney(row.price)}</th><td>{count(row.current?.campaigns)}</td><td>{count(row.current?.sent)}</td>
      {kind === 'mass' && <td>{count(row.current?.opened)} · {rate(views)}</td>}
      <td>{count(row.current?.purchased)} · {rate(purchases)}</td><td>{omMoney(revenue)}</td><td>{source?.partial ? '—' : rate(earlier)}</td></tr>;
  }

  return <section className="ct-mm-panel" aria-label="Эффективность рассылок по ценам" aria-busy={busy}>
    <header className="ct-mm-heading"><div><h3>Эффективность рассылок по ценам</h3><p>Кампании, созданные за период · счётчики на момент загрузки</p></div><button className="ct-button" disabled={busy} onClick={() => void fetchCampaigns()}>{busy ? 'Загрузка…' : report ? 'Обновить рассылки' : 'Загрузить рассылки'}</button></header>
    {error && <p className="ct-mm-notice" role="alert">{error}</p>}
    {source && <>
      <div className="ct-mm-price-view"><div className="ct-mm-period"><button aria-pressed={kind === 'mass'} onClick={() => setKind('mass')}>Обычные рассылки</button><button aria-pressed={kind === 'first'} onClick={() => setKind('first')}>Первое сообщение</button></div></div>
      {source.partial && <p className="ct-mm-notice" role="status">{source.error || 'OnlyMonster вернул неполные данные о рассылках. Показаны доступные записи.'}</p>}
      {showRanking && <div className="ct-mm-price-summary"><div><span>{kind === 'mass' ? 'Чаще открывали' : 'Чаще покупали'}</span><strong>{omMoney(highest.price)} · {rate(highest.observed)}</strong></div><div><span>{kind === 'mass' ? 'Реже открывали' : 'Реже покупали'}</span><strong>{omMoney(lowest.price)} · {rate(lowest.observed)}</strong></div></div>}
      {source.rows.length > 0 ? <div className="ct-mm-scroll ct-mm-campaign-scroll"><table className="ct-mm-table ct-mm-price-table"><thead><tr><th>Цена</th><th>Кампании</th><th>Отправлено</th>{kind === 'mass' && <th>Открыто</th>}<th>Куплено</th><th>GROSS / 100 отправок</th><th>{kind === 'mass' ? 'Открытия ранее' : 'Покупки ранее'}</th></tr></thead><tbody>{source.rows.map(renderCampaign)}</tbody></table></div>
        : !source.error && <p className="ct-mm-note">За эти периоды нет подходящих завершённых платных рассылок.</p>}
      {source.rows.length > 0 && <p className="ct-mm-note">{kind === 'first' ? 'Учитываем первый шаг приоритетной рассылки, если он платный. OnlyMonster отдаёт для него отправки и покупки.' : 'Открытия и покупки считаются от числа отправок обычной рассылки.'} Для выделения лучших и худших цен нужно хотя бы 100 отправок в двух кампаниях на каждую цену.</p>}
    </>}
    {canConfigureKey && <Link className="ct-button" to="/settings">Настроить ключ OnlyMonster</Link>}
  </section>;
}
