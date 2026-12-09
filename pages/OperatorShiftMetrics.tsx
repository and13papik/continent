import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MessageCircle, RefreshCw, Search, UserRound } from 'lucide-react';
import { OnlyMonsterOperators, omMoney } from '../components/OnlyMonsterOperators';
import { getCurrentKyivShift, getCurrentKyivShiftIndex, getKyivDateStr, getShiftRangeForDate, SHIFTS_CONFIG } from '../api/_lib/shifts';
import { operatorIsInactive, shiftMetricTotal, type OperatorShiftReport, type ShiftOperator } from '../operatorShiftMetrics';
import OperatorMetricDetails from '../components/OperatorMetricDetails';
import MetricsNavigation from '../components/MetricsNavigation';
import PpvReview from '../components/PpvReview';
import './Metrics.css';
import './OperatorShiftMetrics.css';

const operationalDate = () => new Intl.DateTimeFormat('en-CA', {timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(getCurrentKyivShift().start));
const dayBefore = (date: string) => new Date(Date.parse(date+'T12:00:00Z')-86400000).toISOString().slice(0,10);
const duration = (value?: number | null) => value == null ? '—' : `${Math.floor(Math.round(value)/60)}м ${Math.round(value)%60}с`;
const timestamp = (value: string) => new Date(value).toLocaleString('ru-RU',{timeZone:'Europe/Kyiv',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
type SortKey = 'messages_count' | 'earnings' | 'reply_time_avg' | 'paid_messages_count' | 'sold_messages_count';
const sortLabels: Record<SortKey, string> = { messages_count: 'по сообщениям', earnings: 'по доходу', reply_time_avg: 'по времени ответа', paid_messages_count: 'по отправленным PPV', sold_messages_count: 'по проданным PPV' };

export default function OperatorShiftMetrics({modelAccess = false, reviewerId}: {modelAccess?: boolean; reviewerId?:string}) {
  const [date,setDate]=useState(operationalDate),[shift,setShift]=useState(getCurrentKyivShiftIndex);
  const [view,setView]=useState<'cards'|'list'>('cards'),[search,setSearch]=useState(''),[sort,setSort]=useState<SortKey>('messages_count'),[ascending,setAscending]=useState(false);
  const [request,setRequest]=useState(0),[snapshot,setSnapshot]=useState<{key:string;report:OperatorShiftReport}|null>(null);
  const [loading,setLoading]=useState(true),[error,setError]=useState(''),[selected,setSelected]=useState<ShiftOperator|null>(null);
  const [activeOnly, setActiveOnly] = useState(false);
  const [review,setReview]=useState<{operator?:{id:string;name:string}}|null>(null);
  const key=`${date}:${shift}`,data=snapshot?.key===key?snapshot.report:null;
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const controller=new AbortController();let active=true;
    setLoading(true);setError('');setSelected(null);
    const query=new URLSearchParams({resource:'shift-operators',date,shift:String(shift)});
    void (async()=>{
      try{
        const response=await fetch(`/api/onlymonster/analytics?${query}`,{signal:controller.signal});
        const report=await response.json();
        if(!response.ok||report.success!==true||!Array.isArray(report.operators)||!Array.isArray(report.accounts)||!report.range||report.date!==date||report.shiftIndex!==shift) throw Error(report.error||'Не удалось загрузить метрики этой смены.');
        if(active)setSnapshot({key,report});
      }catch(err){if(active&&!controller.signal.aborted)setError(err instanceof Error?err.message:'Ошибка загрузки метрик.');}
      finally{if(active)setLoading(false);}
    })();
    return()=>{active=false;controller.abort();};
  },[date,shift,key,request]);
  useEffect(()=>{
    if (!selected) { dialog.current?.close(); return; }
    dialog.current?.showModal();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = overflow; };
  },[selected]);
  const sorted=useMemo(()=>[...(data?.operators||[])].sort((a,b)=>{
    const left=a[sort],right=b[sort];if(left==null)return right==null?0:1;if(right==null)return -1;
    return (ascending?1:-1)*(left-right)||a.name.localeCompare(b.name);
  }),[data,sort,ascending]);
  const visible=sorted.filter(op=>(!activeOnly || !operatorIsInactive(op)) && `${op.name} ${op.user_id} ${(op.creator_ids||[]).map(id=>data?.accounts.find(a=>a.id===id)?.name||id).join(' ')}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const renderModels=(op:ShiftOperator,avatars=false)=>{
    if(!op.creator_ids.length)return avatars?<span className="om-model-avatar om-model-avatar-empty" title="Анкеты не указаны"><UserRound size={15}/></span>:null;
    return op.creator_ids.map(id=>{
      const model=data?.accounts.find(a=>a.id===id),name=model?.name||`Анкета #${id}`;
      return <button key={id} className={avatars?'om-model-avatar':undefined} title={name} aria-label={`${name} · ${op.name}`} onClick={()=>setSelected(op)}>{avatars?<><span aria-hidden="true">{name.replace(/[^\p{L}\p{N}]/gu,'').slice(0,1)}</span>{model?.avatar&&<img src={model.avatar} alt="" loading="lazy" referrerPolicy="no-referrer" onError={e=>{e.currentTarget.style.display='none';}}/>}</>:name}</button>;
    });
  };
  const changeDay=(next:string)=>{if(/^\d{4}-\d{2}-\d{2}$/.test(next))setDate(next);};
  return <div className="ct-page om-workspace om-manual-metrics">
    {modelAccess && <MetricsNavigation />}
    <header className="ct-page-heading"><div><h1>Метрика операторов</h1><p className="om-muted">OnlyMonster · отчёт по выбранной смене · время Киева</p></div><div className="om-actions"><button className="ct-button" type="button" onClick={()=>setReview({})}><MessageCircle size={15}/>PPV без покупки</button><button className="ct-button ct-button-primary" disabled={loading} onClick={()=>setRequest(n=>n+1)}><RefreshCw size={15}/>{loading?'Загрузка…':'Обновить'}</button></div></header>
    <section className="om-metric-selection" aria-label="Выбор смены">
      <div className="om-section-heading"><div className="om-actions"><div className="om-segment"><button aria-pressed={date===operationalDate()} onClick={()=>changeDay(operationalDate())}>Сегодня</button><button aria-pressed={date===dayBefore(operationalDate())} onClick={()=>changeDay(dayBefore(operationalDate()))}>Вчера</button></div><label>Дата начала смены<input aria-label="Дата метрик" type="date" max={getKyivDateStr()} value={date} onChange={e=>changeDay(e.target.value)}/></label></div><span className="om-muted">Обновление вручную</span></div>
      <div className="om-manual-shifts">{SHIFTS_CONFIG.map((item,index)=>{
        const future=Date.parse(getShiftRangeForDate(date,item.index).start)>Date.now();
        return <button key={item.index} aria-pressed={shift===item.index} disabled={future} onClick={()=>setShift(item.index)}><span>{['Ночь','Утро','День','Вечер'][index]}</span><strong>{item.label}</strong>{future&&<small>Ещё не началась</small>}</button>;
      })}</div>
    </section>
    {error&&<p role="alert" className="om-error">{error}{data?' Показан предыдущий снимок — он не обновился.':''}</p>}
    {data?.warnings.map((warning,index)=><p key={index} className="om-notice" role="status">{warning}</p>)}
    {loading&&!data&&<p role="status" className="om-empty">Загружаем метрики выбранной смены…</p>}
    {data&&<>
      <section className="om-hero" aria-label="Итоги выбранной смены" aria-busy={loading}>
        <header><h2>{data.range.label} · {date.split('-').reverse().join('.')}</h2><span>{data.complete?'Завершённая смена':'Смена ещё идёт · данные на момент запроса'}</span></header>
        <div className="om-kpis"><div><span>Продажи операторов · NET ≈</span><strong className="om-income">{omMoney(shiftMetricTotal(data.operators,'earnings'))}</strong></div><div><span>Сообщения</span><strong>{shiftMetricTotal(data.operators,'messages_count')??'—'}</strong></div><div><span>PPV отправлено / продано</span><strong>{shiftMetricTotal(data.operators,'paid_messages_count')??'—'} / {shiftMetricTotal(data.operators,'sold_messages_count')??'—'}</strong></div><div><span>Операторы в отчёте</span><strong>{data.operators.length}</strong></div></div>
        <footer>Снимок: {timestamp(data.generatedAt)} · Интервал: {timestamp(data.range.start)} — {timestamp(data.range.end)}{data.partial?' · Неполные данные':''}</footer>
      </section>
      <section className="om-operators-panel" aria-label="Операторы смены" aria-busy={loading}>
        <header className="om-section-heading"><h2>Операторы <span className="om-muted">{visible.length} / {data.operators.length}</span></h2><div className="om-segment"><button aria-pressed={view==='list'} onClick={()=>setView('list')}>Список</button><button aria-pressed={view==='cards'} onClick={()=>setView('cards')}>Карточки</button></div></header>
        <div className="om-operator-filters"><label className="om-metric-search"><Search size={15}/><input aria-label="Найти оператора или анкету" placeholder="Оператор или анкета…" value={search} onChange={e=>setSearch(e.target.value)}/></label><div className="om-actions"><select aria-label="Сортировка операторов" value={sort} onChange={e=>{const value=e.target.value as SortKey;setSort(value);setAscending(value==='reply_time_avg');}}><option value="messages_count">По сообщениям</option><option value="earnings">По доходу</option><option value="reply_time_avg">По времени ответа</option><option value="paid_messages_count">По отправленным PPV</option><option value="sold_messages_count">По проданным PPV</option></select><button className="ct-button" aria-label={ascending?'По возрастанию':'По убыванию'} onClick={()=>setAscending(value=>!value)}>{ascending?'↑':'↓'}</button></div></div>
        <div className="om-ranking-context"><span>Рейтинг {sortLabels[sort]} <span aria-hidden="true">{ascending?'↑':'↓'}</span></span><label><input type="checkbox" checked={activeOnly} onChange={event=>setActiveOnly(event.target.checked)}/>Только с активностью</label></div>
        <OnlyMonsterOperators operators={visible} view={view} formatDuration={duration} onDetail={setSelected} renderModels={renderModels} modelNames={op=>op.creator_ids.map(id=>data.accounts.find(account=>account.id===id)?.name || `Анкета #${id}`).join(' · ')} getRank={op=>sorted.findIndex(row=>row.user_id===op.user_id)+1} highlightRanks={sort==='reply_time_avg'?ascending:!ascending} isHandover={()=>false} estimated refined/>
      </section>
      <p className="om-metric-note">NET ≈ — расчёт после комиссии 20% от продаж PPV, постов и чаевых. «Конверсия PPV» — отношение проданных к отправленным за этот интервал; покупки могут относиться к более ранним сообщениям. «—» означает, что показатель не предоставлен или его нельзя корректно объединить.</p>
    </>}
    <dialog ref={dialog} className="om-metric-drawer" onCancel={()=>setSelected(null)} onClose={()=>setSelected(null)} onClick={e=>{if(e.target===e.currentTarget)setSelected(null);}} aria-labelledby="operator-metrics-title">
      {selected&&data&&<OperatorMetricDetails operator={selected} report={data} models={renderModels(selected)} modelAvatars={renderModels(selected,true)} formatDuration={duration} onClose={()=>setSelected(null)} onReviewPpv={()=>{setSelected(null);setReview({operator:{id:selected.user_id,name:selected.name}});}}/>}
    </dialog>
    <PpvReview options={review} onClose={()=>setReview(null)} range={review?getShiftRangeForDate(date,shift):null} date={date} accounts={data?.accounts || []} reviewerId={reviewerId}/>
  </div>;
}
