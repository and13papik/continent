import React,{useEffect,useRef,useState} from 'react';
import {History,RefreshCw,ChevronDown} from 'lucide-react';
import type {RosterHistoryEvent} from '../rosterHistory';
export default function RosterHistory({periodId,revision}:{periodId:string;revision?:string}) {
  const [open,setOpen]=useState(false),[events,setEvents]=useState<RosterHistoryEvent[]>([]),[cursor,setCursor]=useState<string|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState('');
  const request=useRef<AbortController|null>(null);
  const load=async(after?:string)=>{
    request.current?.abort();const controller=new AbortController();request.current=controller;setLoading(true);setError('');
    try {const params=new URLSearchParams({action:'history',periodId,...(after?{cursor:after}:{})});const r=await fetch(`/api/roster?${params}`,{signal:controller.signal,cache:'no-store'});if(!r.ok)throw new Error();const data=await r.json();if(!Array.isArray(data.events))throw new Error();if(!controller.signal.aborted){setEvents(prev=>after?[...prev,...data.events]:data.events);setCursor(data.nextCursor);}}
    catch {if(!controller.signal.aborted)setError('Не удалось загрузить историю. Попробуйте обновить.');}
    finally {if(!controller.signal.aborted)setLoading(false);}
  };
  useEffect(()=>{setEvents([]);setCursor(null);setError('');if(open)void load();return()=>request.current?.abort();},[periodId,revision,open]);
  return <section className="ct-roster-history" aria-label="История состава"><header><div><h2><History size={17}/>История изменений</h2><p>Назначения за выбранный месяц и общие изменения команды · время Киева</p></div><button className="ct-button" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'Скрыть историю':'Показать историю'}</button></header>
    {open && <><div className="ct-roster-history-toolbar"><small>Автор — аккаунт, сохранивший изменения. История до включения журнала недоступна.</small><button className="ct-button" disabled={loading} onClick={()=>void load()}><RefreshCw size={14}/>Обновить историю</button></div>
    {error&&<p role="alert" className="ct-roster-history-error">{error}</p>}
    {!loading&&!error&&!events.length&&<p className="ct-roster-history-empty">На этой странице истории нет изменений состава.</p>}
    <ol>{events.map(event=><li key={event.id}><details><summary><span><strong>{event.title}</strong>{event.context && <span className="ct-roster-history-context">{event.context}</span>}<small>{event.role==='system'?'Система':`@${event.actor}`} · {new Date(event.at).toLocaleString('ru-RU',{timeZone:'Europe/Kyiv'})}{!event.periodId?' · Общее для всех месяцев':''}</small></span><ChevronDown size={16}/></summary><dl>{event.changes.map((c,i)=><div key={i}><dt>{c.field}</dt><dd><span>{c.before}</span><b aria-label="стало">→</b><span>{c.after}</span></dd></div>)}</dl></details></li>)}</ol>
    {loading&&<p role="status">Загрузка истории…</p>}{cursor&&<button className="ct-button" disabled={loading} onClick={()=>void load(cursor)}>Показать ещё</button>}</>}
  </section>;
}
