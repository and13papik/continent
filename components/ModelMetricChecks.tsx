import React, { useEffect, useRef, useState } from 'react';
import { omMoney } from './OnlyMonsterOperators';
import { campaignSlots, checkComparisonMinimum, checkpointHours, checkpointStatus, checkpointTime, checkSnapshotRates, compareCheckSnapshots, type CheckCampaignKind, type CheckCampaignRef, type CheckOutcome, type CheckSnapshot, type CheckStatus, type CheckpointHours, type ModelCheck } from '../modelChecks';
import type { ModelAccount } from '../modelMetrics';

type Suggestion = {title:string;plan:string};
type CampaignSelection = {kind:CheckCampaignKind;control:string;test:string};
type CheckChange = {status:CheckStatus;campaigns?:CampaignSelection;result?:string;outcome?:CheckOutcome};
const labels = {planned:'Запланирована',active:'В работе',completed:'Завершена',stopped:'Остановлена'};
const outcomes = {promising:'Перспективно',no_improvement:'Улучшения нет',inconclusive:'Данных недостаточно'};
const slotName = {control:'Контроль',test:'Тест'};
const kyivTime = new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Kyiv',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const rate = (num: number | null) => num == null ? '—' : `${num.toLocaleString('ru-RU',{maximumFractionDigits:1})}%`;
const displayTime = (iso: string | number) => kyivTime.format(new Date(iso));

async function request<T>(account: string, extra?: Record<string,string>, init?: RequestInit): Promise<T> {
  const query = new URLSearchParams({account,...extra});
  const recent = init?.signal ? AbortSignal.any([init.signal,AbortSignal.timeout(42000)]) : AbortSignal.timeout(42000);
  const response = await fetch(`/api/onlymonster/model-checks?${query}`,{...init,signal:recent});
  const body = await response.json();
  if (!response.ok || body.success !== true) throw Error(body.error || 'Журнал временно недоступен.');
  return body;
}

function failure(error: unknown) {
  return error instanceof Error && !['AbortError','TypeError','TimeoutError','SyntaxError'].includes(error.name) ? error.message : 'Журнал временно недоступен. Повторите запрос.';
}

export default function ModelMetricChecks({account,accounts,suggestion,clearSuggestion}: {
  account:ModelAccount; accounts:ModelAccount[]; suggestion:Suggestion | null; clearSuggestion:() => void;
}) {
  const [journal,setJournal] = useState<{checks:ModelCheck[];snapshots:CheckSnapshot[]} | null>(null);
  const [loading,setLoading] = useState(true);
  const [working,setWorking] = useState(false);
  const [error,setError] = useState('');
  const [note,setNote] = useState('');
  const [draft,setDraft] = useState<Suggestion | null>(suggestion);
  const draftId = useRef<string | null>(null);
  const io = useRef<AbortController | null>(null);
  const active = useRef<AbortController | null>(null);

  function refresh() {
    io.current?.abort();
    const controller = new AbortController();
    io.current = controller;
    setLoading(true);
    setError('');
    void request<{checks:ModelCheck[];snapshots:CheckSnapshot[]}>(account.id,undefined,{signal:controller.signal})
      .then(result => {if (!controller.signal.aborted) setJournal(result);})
      .catch(reason => {if (!controller.signal.aborted) setError(failure(reason));})
      .finally(() => {if (!controller.signal.aborted) setLoading(false);});
  }

  useEffect(() => {
    refresh();
    return () => { io.current?.abort(); active.current?.abort(); };
  }, [account.id]);
  useEffect(() => {
    if (suggestion) { draftId.current = null; setDraft(suggestion); clearSuggestion(); }
  }, [suggestion]);

  async function write(method: 'POST' | 'PATCH', target: string, body: object) {
    if (active.current) return false;
    const controller = new AbortController();
    active.current = controller;
    setWorking(true);
    setError('');
    setNote('');
    try {
      const {check} = await request<{check:ModelCheck}>(target,undefined,{method,signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      if (controller.signal.aborted) return false;
      if (target === account.id) {
        setJournal(current => ({checks:current?.checks.some(row => row.id === check.id)
          ? current.checks.map(row => row.id === check.id ? check : row)
          : [check,...(current?.checks ?? [])],snapshots:current?.snapshots ?? []}));
      }
      return true;
    } catch (reason) {
      if (!controller.signal.aborted) setError(failure(reason));
      return false;
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setWorking(false);
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!draft || working) return;
    draftId.current ??= crypto.randomUUID();
    if (await write('POST',account.id,{...draft,requestId:draftId.current})) {
      setDraft(null);
      setNote('Проверка добавлена.');
    }
  }

  return <section className="ct-mm-panel ct-mm-checks" aria-label="Проверки модели" aria-busy={loading}>
    <header className="ct-mm-heading"><div><h3>Проверки модели</h3><p>План, контрольные точки и результаты</p></div><div className="ct-mm-actions">
      <button type="button" className="ct-button" disabled={loading || working} onClick={refresh}>Обновить журнал</button>
      <button type="button" className="ct-button ct-button-primary" disabled={working} onClick={() => {draftId.current = null;setDraft({title:'',plan:''});}}>Новая проверка</button>
    </div></header>
    {error && <p className="ct-mm-notice" role="alert">{error}</p>}
    {note && <p className="ct-mm-note" role="status">{note}</p>}
    {draft && <form className="ct-mm-check-form" onSubmit={save}>
      <label>Название<input value={draft.title} maxLength={160} required onChange={event => setDraft({...draft,title:event.target.value})}/></label>
      <label>Что проверяем<textarea value={draft.plan} maxLength={1500} required rows={3} onChange={event => setDraft({...draft,plan:event.target.value})}/></label>
      <div className="ct-mm-actions"><button className="ct-button ct-button-primary" disabled={working || !draft.title.trim() || !draft.plan.trim()}>Сохранить проверку</button>
        <button type="button" className="ct-button" disabled={working} onClick={() => setDraft(null)}>Отмена</button></div>
    </form>}
    {loading && !journal && <p className="ct-mm-note" role="status">Загружаем журнал…</p>}
    {journal?.checks.length === 0 && !draft && <p className="ct-mm-note">Проверок пока нет. Создайте первую или начните с сигнала в динамике.</p>}
    {journal && <div className="ct-mm-check-list">{journal.checks.map(check => <CheckCard key={check.id} check={check} accounts={accounts}
      snapshots={journal.snapshots.filter(row => row.check_id === check.id)} busy={working || loading}
      change={change => write('PATCH',account.id,{id:check.id,revision:check.revision,...change})}
      copy={async (target,requestId) => {
        const ok = await write('POST',target,{title:check.title,plan:check.plan,sourceId:check.id,requestId});
        if (ok) setNote(`Кейс добавлен в проверки модели ${accounts.find(row => row.id === target)?.name ?? ''}.`);
        return ok;
      }}/>)}</div>}
  </section>;
}

function CheckCard({check,accounts,snapshots,busy,change,copy}: {
  check:ModelCheck; accounts:ModelAccount[]; snapshots:CheckSnapshot[]; busy:boolean;
  change:(payload: CheckChange) => Promise<boolean>; copy:(account: string,requestId: string) => Promise<boolean>;
}) {
  const [link,setLink] = useState(false);
  const [campaignKind,setCampaignKind] = useState<CheckCampaignKind>('mass');
  const [campaigns,setCampaigns] = useState<CheckCampaignRef[]>([]);
  const [chosen,setChosen] = useState({control:'',test:''});
  const [progress,setProgress] = useState(false);
  const [listError,setListError] = useState('');
  const [result,setResult] = useState('');
  const [outcome,setOutcome] = useState<CheckOutcome>('inconclusive');
  const [target,setTarget] = useState('');
  const [copied,setCopied] = useState(false);
  const copyId = useRef<string | null>(null);
  const fetcher = useRef<AbortController | null>(null);
  useEffect(() => () => fetcher.current?.abort(), []);

  async function listCampaigns() {
    fetcher.current?.abort();
    const current = new AbortController();
    fetcher.current = current;
    setProgress(true);
    setListError('');
    try {
      const data = await request<{campaigns:CheckCampaignRef[]}>(check.account_id,{action:'campaigns',kind:campaignKind},{signal:current.signal});
      if (!current.signal.aborted) {
        setCampaigns(data.campaigns);
        if (!data.campaigns.length) setListError('OnlyMonster не вернул недавних отправленных кампаний этого типа.');
      }
    } catch (reason) {
      if (!current.signal.aborted) setListError(failure(reason));
    } finally {
      if (!current.signal.aborted) setProgress(false);
    }
  }

  const distinct = chosen.control && chosen.test && chosen.control !== chosen.test;
  const targets = accounts.filter(row => row.id !== check.account_id);
  return <article className="ct-mm-check-card">
    <div className="ct-mm-check-title"><h4>{check.title}</h4><span className="ct-mm-change" data-color={check.status === 'completed' && check.outcome === 'promising' ? 'up' : undefined}>{check.outcome === 'promising' ? 'Кейс · Перспективно' : labels[check.status]}</span></div>
    <p>{check.plan}</p>
    {check.source_id && <small className="ct-mm-muted">Создана по сохранённому кейсу</small>}
    {check.campaigns && <CheckComparison check={check} snapshots={snapshots}/>}
    {check.result && <p><strong>{check.outcome ? outcomes[check.outcome] : 'Результат'}</strong> · {check.result}</p>}
    {check.status === 'planned' && <>
      <div className="ct-mm-actions"><button type="button" className="ct-button" aria-expanded={link} disabled={busy} onClick={() => setLink(!link)}>Привязать рассылки</button>
        {!link && <button type="button" className="ct-button" disabled={busy} onClick={() => void change({status:'active'})}>Начать проверку</button>}</div>
      {link && <div className="ct-mm-check-link">
        <div className="ct-mm-actions"><label>Тип рассылки<select aria-label="Тип рассылки" value={campaignKind} onChange={event => {fetcher.current?.abort();setProgress(false);setCampaigns([]);setListError('');setChosen({control:'',test:''});setCampaignKind(event.target.value as CheckCampaignKind);}}><option value="mass">Обычная</option><option value="first">Первое сообщение</option></select></label>
          <button type="button" className="ct-button" disabled={busy || progress} onClick={() => void listCampaigns()}>{progress ? 'Загрузка…' : 'Загрузить недавние рассылки'}</button></div>
        {listError && <p role="status" className="ct-mm-muted">{listError}</p>}
        {campaigns.length > 0 && <><div className="ct-mm-check-picker">{campaignSlots.map(slot => <label key={slot}>{slotName[slot]}<select aria-label={slotName[slot]} value={chosen[slot]} onChange={event => setChosen({...chosen,[slot]:event.target.value})}>
          <option value="">Выберите рассылку</option>{campaigns.map(row => <option key={row.id} value={row.id}>{displayTime(row.referenceAt)} · {row.price == null ? 'цена неизвестна' : omMoney(row.price)} · #{row.id}</option>)}
        </select></label>)}</div><p className="ct-mm-muted">Снимки делаются через 24 и 72 часа от времени кампании по OnlyMonster. Киев.</p>
        <button type="button" className="ct-button ct-button-primary" disabled={busy || !distinct} onClick={() => void change({status:'active',campaigns:{kind:campaignKind,...chosen}})}>Начать со снимками</button></>}
      </div>}
    </>}
    {(check.status === 'active' || check.status === 'planned') && <details className="ct-mm-check-result"><summary>{check.status === 'planned' ? 'Остановить проверку' : 'Записать результат'}</summary>
      <label>Наблюдения<textarea value={result} maxLength={2000} rows={2} onChange={event => setResult(event.target.value)}/></label>
      {check.status === 'active' && <label>Оценка<select aria-label="Оценка" value={outcome} onChange={event => setOutcome(event.target.value as CheckOutcome)}>{Object.entries(outcomes).map(([id,title]) => <option key={id} value={id}>{title}</option>)}</select></label>}
      <div className="ct-mm-actions">{check.status === 'active' && <button type="button" className="ct-button ct-button-primary" disabled={busy || !result.trim()} onClick={() => void change({status:'completed',result,outcome})}>Завершить проверку</button>}
        <button type="button" className="ct-button" disabled={busy || !result.trim()} onClick={() => void change({status:'stopped',result})}>Остановить</button></div>
    </details>}
    {check.status === 'completed' && check.outcome === 'promising' && targets.length > 0 && <div className="ct-mm-actions">
      <label>Повторить на модели<select aria-label="Повторить на модели" value={target} onChange={event => {setTarget(event.target.value);copyId.current = null;setCopied(false);}}><option value="">Выберите модель</option>{targets.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}</select></label>
      <button type="button" className="ct-button" disabled={busy || !target || copied} onClick={async () => {copyId.current ??= crypto.randomUUID();setCopied(await copy(target,copyId.current));}}>{copied ? 'Кейс скопирован' : 'Скопировать кейс'}</button>
    </div>}
  </article>;
}

const metricNumber = (value: number | null | undefined) => value == null ? '—' : value.toLocaleString('ru-RU',{maximumFractionDigits:2});
function signed(value: number | null, format: (value: number) => string) {
  if (value == null) return '—';
  const magnitude = Math.round(Math.abs(value)*100)/100;
  return `${magnitude > 0 ? value > 0 ? '+' : '−' : ''}${format(magnitude)}`;
}

function CheckComparison({check,snapshots}: {check:ModelCheck;snapshots:CheckSnapshot[]}) {
  const [picked,setPicked] = useState<CheckpointHours | null>(null);
  const now = Date.now();
  const points = checkpointHours.map(hours => {
    const control = snapshots.find(item => item.hours === hours && item.slot === 'control');
    const test = snapshots.find(item => item.hours === hours && item.slot === 'test');
    const waiting = campaignSlots.some(slot => {
      const capture = slot === 'control' ? control : test;
      return !capture && check.status === 'active' && checkpointStatus(check.campaigns![slot].referenceAt,hours,now) !== 'missed';
    });
    const state = control && test ? 'Готово' : waiting ? 'Ожидаем' : 'Нет пары';
    return {hours,control,test,state};
  });
  const point = points.find(item => item.hours === picked) ?? [...points].reverse().find(item => item.control && item.test)
    ?? points.find(item => item.control || item.test) ?? points[0];
  const result = compareCheckSnapshots(point.control,point.test);
  const status = result.status === 'small' ? 'Пока мало данных' : result.status === 'available' ? 'Оба варианта доступны' : 'Для сравнения нужны оба снимка';
  return <section className="ct-mm-check-comparison" aria-label="Сравнение контроля и теста">
    <header className="ct-mm-check-title"><h4>Контроль и тест</h4>
      <div className="ct-mm-period" role="group" aria-label="Контрольная точка">{points.map(item => <button key={item.hours} type="button" aria-label={`Снимки через ${item.hours} часа`}
        aria-pressed={point.hours === item.hours} onClick={() => setPicked(item.hours)}>{item.hours} ч · {item.state}</button>)}</div>
    </header>
    <div className="ct-mm-scroll"><table className="ct-mm-table ct-mm-check-metrics">
      <thead><tr><th>Показатель</th><th>Контроль</th><th>Тест</th><th>Разница</th></tr></thead>
      <tbody>
        <tr><th scope="row">Отправлено</th><td>{metricNumber(point.control?.sent)}</td><td>{metricNumber(point.test?.sent)}</td><td>—</td></tr>
        <tr><th scope="row">Покупки</th><td>{metricNumber(point.control?.purchased)}</td><td>{metricNumber(point.test?.purchased)}</td><td>{signed(result.purchaseDelta,metricNumber)}</td></tr>
        <tr><th scope="row">Купили из отправок</th><td>{rate(result.controlRates?.buys ?? null)}</td><td>{rate(result.testRates?.buys ?? null)}</td><td>{signed(result.rateDelta,value => `${metricNumber(value)} п. п.`)}</td></tr>
        <tr><th scope="row">Выручка на 100 отправок <small>до комиссии</small></th><td>{omMoney(result.controlRates?.gross)}</td><td>{omMoney(result.testRates?.gross)}</td>
          <td className="ct-mm-check-lift" data-color={result.grossDelta == null || Math.abs(result.grossDelta) < .005 ? undefined : result.grossDelta > 0 ? 'up' : 'down'}>{signed(result.grossDelta,omMoney)}</td></tr>
      </tbody>
    </table></div>
    <div className="ct-mm-check-quality" data-status={result.status}><strong>{status}</strong>
      {result.status === 'small' && <p>Ориентир журнала: {checkComparisonMinimum.sentPerVariant} отправок на вариант и {checkComparisonMinimum.purchasesTogether} покупок суммарно.</p>}
      {result.status === 'available' && <p>Сравните также аудитории и условия отправки. Суммы показаны до комиссии.</p>}
      {result.status === 'incomplete' && <p>{point.state === 'Ожидаем' ? 'Показываем полученные данные. Разница появится, когда будет второй снимок.' : 'Для этой контрольной точки одного или обоих снимков нет.'}</p>}
    </div>
    <details className="ct-mm-check-raw"><summary>Все снимки и время сбора</summary><SnapshotTable check={check} snapshots={snapshots}/></details>
  </section>;
}

function SnapshotTable({check,snapshots}: {check:ModelCheck;snapshots:CheckSnapshot[]}) {
  const now = Date.now();
  return <div className="ct-mm-scroll"><table className="ct-mm-table ct-mm-snapshot-table">
    <thead><tr><th>Отправка</th><th>Снимок</th><th>Отправлено</th><th>Открыли</th><th>Купили</th><th>GROSS / 100</th></tr></thead>
    <tbody>{checkpointHours.flatMap(hours => campaignSlots.map(slot => {
      const capture = snapshots.find(row => row.slot === slot && row.hours === hours);
      const campaign = check.campaigns![slot];
      const checkpoint = checkpointStatus(campaign.referenceAt,hours,now);
      const rates = capture ? checkSnapshotRates(capture) : null;
      const timestamp = capture ? displayTime(capture.sampled_at) : check.status !== 'active' || checkpoint === 'missed' ? 'Нет снимка'
        : checkpoint === 'waiting' ? displayTime(checkpointTime(campaign.referenceAt,hours)) : 'Ожидает снимка';
      return <tr key={`${hours}:${slot}`}><th scope="row">{slotName[slot]} · {hours} ч</th><td>{timestamp}</td><td>{capture?.sent ?? '—'}</td>
        <td>{rate(rates?.opens ?? null)}</td><td>{rate(rates?.buys ?? null)}</td><td>{omMoney(rates?.gross)}</td></tr>;
    }))}</tbody>
  </table></div>;
}
