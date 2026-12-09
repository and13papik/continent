import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ClipboardCheck, FileUp, MessageCircle, Search, X } from 'lucide-react';
import type { KyivShift } from '../api/_lib/shifts';
import type { MetricIdentity } from '../operatorShiftMetrics';
import { MAX_TRACKER_BYTES, hasTrackerColumns, readTrackerFile, reviewName, trackerAttempts, validOnlyFansId, validOnlyMonsterId } from '../ppvReview';
import type { PpvAttempt, PurchaseStatus, ReviewChatMessage, TrackerColumn, TrackerFile, TrackerMapping, TrackerZone } from '../ppvReview';
import './PpvReview.css';

const dateTime = new Intl.DateTimeFormat('ru-RU', {timeZone:'Europe/Kyiv', day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit'});
const money = new Intl.NumberFormat('ru-RU', {style:'currency', currency:'USD'});
const statusNames: Record<PurchaseStatus, string> = {unpaid:'Без покупки',paid:'Куплено',unknown:'Нет статуса'};
const columns: [TrackerColumn,string][] = [
  ['sentAt','Дата отправки'],['account','Анкета'],['sender','Чаттер'],['fan','Фан или ссылка на чат'],
  ['fanId','ID фана'],['price','Цена'],['purchased','Куплено'],['id','ID сообщения'],
  ['accountId','ID анкеты'],['senderId','ID чаттера'],['kind','Тип отправки'],
];
type ReviewNote = { checked: boolean; text: string };
const emptyNote: ReviewNote = {checked:false,text:''};
type Group = { key: string; attempts: PpvAttempt[] };
type Chat = { messages: ReviewChatMessage[]; partial: boolean };
type OpenOptions = { operator?: {id:string;name:string} };

function senderKey(row: PpvAttempt) { return row.senderId || reviewName(row.sender); }

function groupByChat(attempts: PpvAttempt[]) {
  const grouped = new Map<string,Group>();
  for (const row of attempts) {
    const key = row.fanId ? JSON.stringify([row.accountId || reviewName(row.account),row.fanId]) : row.key;
    const existing = grouped.get(key);
    if (existing) existing.attempts.push(row);
    else grouped.set(key,{key,attempts:[row]});
  }
  return [...grouped.values()];
}

function accountFor(row: PpvAttempt, accounts: MetricIdentity[]) {
  const matches = accounts.filter(account => row.accountId
    ? account.id === row.accountId || account.platformAccountId === row.accountId
    : [account.name, account.username, account.label].some(name => name && reviewName(name) === reviewName(row.account)));
  if (matches.length === 1) return matches[0].id;
  return !matches.length && !accounts.length ? row.accountId || '' : '';
}

function Badge({status}: {status:PurchaseStatus}) {
  return <span className="ppv-badge" data-status={status}>{statusNames[status]}</span>;
}

function Conversation({chat, attempt}: {chat:Chat;attempt:PpvAttempt}) {
  const anchor = useRef<HTMLDivElement>(null);
  const exact = attempt.messageId
    ? chat.messages.find(message => message.id === attempt.messageId)
    : chat.messages.filter(message => message.outgoing && message.price === attempt.price && Math.abs(Date.parse(message.at) - attempt.sentAt) < 1000);
  const match = Array.isArray(exact) ? exact.length === 1 ? exact[0] : undefined : exact;
  useEffect(() => { anchor.current?.scrollIntoView?.({block:'center'}); }, [chat,attempt.key]);
  function renderMessage(message:ReviewChatMessage) {
    return <div key={message.id} ref={match?.id === message.id ? anchor : undefined} className="ppv-message" data-outgoing={message.outgoing} data-anchor={match?.id === message.id}>
      <small>{message.outgoing?'Анкета':'Фан'} · {dateTime.format(new Date(message.at))}</small>
      {message.price != null && <div className="ppv-message-price"><strong>{money.format(message.price)}</strong><Badge status={message.purchase}/></div>}
      {message.text && <div>{message.text}</div>}
      {message.attachments > 0 && <small>Вложения · {message.attachments}</small>}
    </div>;
  }
  const marker = <div ref={anchor} className="ppv-anchor-marker"><strong>PPV из выгрузки · {money.format(attempt.price)}</strong><Badge status={attempt.purchase}/><small>{dateTime.format(attempt.sentAt)} · {attempt.sender}</small></div>;
  if (!match && attempt.messageId) {
    const before = chat.messages.filter(message => Date.parse(message.at) <= attempt.sentAt);
    const after = chat.messages.filter(message => Date.parse(message.at) > attempt.sentAt);
    return <div className="ppv-conversation">
      {chat.partial && <p className="ppv-notice" role="status">OnlyMonster загрузил только часть диалога.</p>}
      {before.map(renderMessage)}{marker}{after.map(renderMessage)}
    </div>;
  }
  return <div className="ppv-conversation">
    {chat.partial && <p className="ppv-notice" role="status">OnlyMonster загрузил только часть диалога.</p>}
    {!match && <p className="ppv-notice">PPV из выгрузки не найдено среди последних сообщений.</p>}
    {chat.messages.map(renderMessage)}
  </div>;
}

export default function PpvReview({options,onClose,range,date,accounts,reviewerId}: {
  options:OpenOptions|null; onClose:()=>void; range:KyivShift|null; date:string;
  accounts:MetricIdentity[]; reviewerId?:string;
}) {
  const dialog=useRef<HTMLDialogElement>(null), request=useRef<AbortController|null>(null), importSequence=useRef(0);
  const [file,setFile]=useState<TrackerFile|null>(null), [mapping,setMapping]=useState<TrackerMapping>({});
  const [zone,setZone]=useState<TrackerZone>('kyiv'),[editingColumns,setEditingColumns]=useState(false),[importError,setImportError]=useState('');
  const [status,setStatus]=useState<PurchaseStatus|'all'>('unpaid'),[sender,setSender]=useState(''),[accountFilter,setAccountFilter]=useState(''),[search,setSearch]=useState('');
  const [selection,setSelection]=useState<PpvAttempt|null>(null),[chosenAccount,setChosenAccount]=useState(''),[fanInput,setFanInput]=useState('');
  const [chat,setChat]=useState<Chat|null>(null),[chatError,setChatError]=useState(''),[loading,setLoading]=useState(false);
  const [limit,setLimit]=useState(40),[copyState,setCopyState]=useState('');
  const storageKey = reviewerId ? `ct:ppv-review:${reviewerId}` : '';
  const [notes,setNotes]=useState<Record<string,ReviewNote>>(()=>{
    try { return storageKey ? JSON.parse(sessionStorage.getItem(storageKey) || '{}') || {} : {}; } catch { return {}; }
  });
  const focusOperator=options?.operator;
  const open=options!==null;

  function clearChat() {
    request.current?.abort();
    request.current=null;
    setChat(null);setChatError('');setLoading(false);setCopyState('');
  }
  function resetFilters() {
    setSender('');setAccountFilter('');setSearch('');setStatus('unpaid');setLimit(40);setSelection(null);clearChat();
  }
  useEffect(()=>{
    if(!open) { dialog.current?.close(); return; }
    const modal=dialog.current;
    modal?.showModal();
    const overflow=document.body.style.overflow;
    document.body.style.overflow='hidden';
    return () => { request.current?.abort(); modal?.close(); document.body.style.overflow=overflow; };
  },[open]);
  useEffect(()=>{ resetFilters(); },[open,focusOperator?.id,date,range?.label]);
  useEffect(()=>()=>{importSequence.current++;},[]);

  const parsed=useMemo(()=>file ? trackerAttempts(file,mapping,zone) : null,[file,mapping,zone]);
  const inRange=useMemo(()=>{
    if(!parsed || !range) return [];
    const start=Date.parse(range.start),end=Date.parse(range.end);
    return parsed.attempts.filter(row=>row.sentAt>=start && row.sentAt<end);
  },[parsed,range?.start,range?.end]);
  const operatorAttempts=inRange.filter(row=>!focusOperator || (row.senderId
    ? row.senderId===focusOperator.id : reviewName(row.sender)===reviewName(focusOperator.name)));
  const senders=[...new Map(operatorAttempts.map(row=>[senderKey(row),row.sender])).entries()];
  const accountNames=[...new Set(operatorAttempts.map(row=>row.account))];
  const inFilters=operatorAttempts.filter(row=>(!sender || senderKey(row)===sender) && (!accountFilter || row.account===accountFilter)
    && (!search.trim() || reviewName(`${row.fan} ${row.fanId||''}`).includes(reviewName(search))));
  const attempts=inFilters.filter(row=>status==='all' || row.purchase===status);
  const grouped=groupByChat(attempts);
  const selectedGroup=selection ? grouped.find(group=>group.attempts.some(row=>row.key===selection.key)) : undefined;
  const selected=selectedGroup ? selection : null;
  const note=selected ? notes[selected.key] || emptyNote : emptyNote;
  const onlyFansAccounts=accounts.filter(account=>!account.platform || account.platform==='onlyfans');

  function saveNote(value:ReviewNote) {
    if (!selected) return;
    setCopyState('');
    const next={...notes,[selected.key]:value};
    setNotes(next);
    try { if(storageKey) sessionStorage.setItem(storageKey,JSON.stringify(next)); } catch { /* The note remains available for copying. */ }
  }
  async function copyNote() {
    if(!selected || !note.text.trim()) return;
    try {
      await navigator.clipboard.writeText(`${selected.sender} · ${selected.account} · ${dateTime.format(selected.sentAt)} · PPV ${money.format(selected.price)}\n${note.text.trim()}`);
      setCopyState('Скопировано');
    } catch { setCopyState('Скопируйте текст из поля.'); }
  }
  async function importFile(upload?:File) {
    if(!upload)return;
    const version=++importSequence.current;
    setImportError('');
    try {
      if(upload.size>MAX_TRACKER_BYTES) throw new Error('Выгрузка больше 5 МБ. Выберите более короткий период.');
      const buffer=await upload.arrayBuffer();
      const bytes=new Uint8Array(buffer);
      if(bytes[0]===0x50 && bytes[1]===0x4b && bytes[2]===3 && bytes[3]===4) throw new Error('Сохраните выгрузку как CSV или TSV и загрузите снова.');
      const encoding=bytes[0]===0xff && bytes[1]===0xfe ? 'utf-16le' : bytes[0]===0xfe && bytes[1]===0xff ? 'utf-16be' : 'utf-8';
      let raw:string;
      try { raw=new TextDecoder(encoding,{fatal:true}).decode(buffer); }
      catch { raw=new TextDecoder('windows-1251').decode(buffer); }
      const imported=readTrackerFile(raw);
      if (importSequence.current!==version) return;
      resetFilters();
      setMapping(imported.mapping);setFile(imported);
      setEditingColumns(!hasTrackerColumns(imported.mapping));
    } catch(error) {
      if(importSequence.current===version)setImportError(error instanceof Error?error.message:'Не удалось открыть выгрузку.');
    }
  }
  function choose(row:PpvAttempt) {
    clearChat();setSelection(row);setChosenAccount(accountFor(row,onlyFansAccounts));setFanInput(row.fanId || '');
  }
  async function openConversation() {
    if (!selected || !validOnlyMonsterId(chosenAccount) || !validOnlyFansId(fanInput) || request.current) return;
    const controller=new AbortController();
    request.current=controller;setChatError('');setChat(null);setLoading(true);
    try {
      const response=await fetch('/api/onlymonster/analytics?resource=ppv-review-chat',{
        method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',signal:controller.signal,
        body:JSON.stringify({accountId:chosenAccount,fanId:fanInput,messageId:selected.messageId}),
      });
      const result=await response.json();
      if (!response.ok || result.success!==true || !Array.isArray(result.messages)) throw new Error(result.error||'Не удалось открыть диалог.');
      if (!controller.signal.aborted) setChat({messages:result.messages,partial:result.partial===true});
    } catch(error) {
      if(!controller.signal.aborted)setChatError(error instanceof Error?error.message:'Не удалось открыть диалог.');
    } finally {
      if(request.current===controller) {request.current=null;setLoading(false);}
    }
  }

  return <dialog ref={dialog} className="ppv-modal" aria-labelledby="ppv-title" onCancel={event=>{event.preventDefault();onClose();}}
    onClick={event=>{if(event.target===event.currentTarget)onClose();}}>
    {open && <div className="ppv-workspace">
      <header className="ppv-heading"><div><h2 id="ppv-title">Разбор PPV</h2><p>{date.split('-').reverse().join('.')} · {range?.label} · Киев{focusOperator? ` · ${focusOperator.name}` : ''}</p></div><button autoFocus type="button" className="ct-button ppv-close" aria-label="Закрыть разбор PPV" onClick={onClose}><X size={18}/></button></header>
      <div className="ppv-import-row">
        <label className="ct-button ppv-upload"><FileUp size={16}/>{file?'Заменить выгрузку':'Загрузить выгрузку'}<input type="file" accept=".csv,.tsv,text/csv,text/tab-separated-values" aria-label="Загрузить выгрузку Message Tracker" onChange={event=>{void importFile(event.target.files?.[0]);event.target.value='';}}/></label>
        {file ? <><button type="button" className="ct-button" aria-expanded={editingColumns} onClick={()=>setEditingColumns(!editingColumns)}>Колонки</button><span>Статус покупки на момент выгрузки</span></> : <span>CSV или TSV из Message Tracker</span>}
      </div>
      {importError&&<p className="ppv-notice" role="alert">{importError}</p>}
      {file&&editingColumns&&<section className="ppv-columns" aria-label="Колонки выгрузки">
        <p>Свяжите поля с колонками файла. Для открытия диалога нужен ID фана или ссылка на чат.</p>
        <div>{columns.map(([field,label])=><label key={field}>{label}<select value={mapping[field]??''} onChange={event=>{const value=event.target.value;setMapping(current=>({...current,[field]:value===''?undefined:Number(value)}));resetFilters();}}><option value="">Не выбрана</option>{file.headers.map((header,index)=><option key={index} value={index}>{header||`Колонка ${index+1}`}</option>)}</select></label>)}
          <label>Часовой пояс выгрузки<select value={zone} onChange={event=>{setZone(event.target.value as TrackerZone);resetFilters();}}><option value="kyiv">Киев</option><option value="utc">UTC</option></select></label>
        </div><button type="button" className="ct-button" disabled={!parsed} onClick={()=>setEditingColumns(false)}>Готово</button>
      </section>}
      {file && !parsed && <p className="ppv-notice" role="status">Для списка нужны дата отправки, анкета, чаттер, фан, цена и статус покупки.</p>}
      {parsed && parsed.invalid>0 && <p className="ppv-notice" role="status">Пропущено строк с неполными данными или неизвестным форматом · {parsed.invalid}</p>}
      {parsed && <div className="ppv-split">
        <section className="ppv-list" aria-label="Диалоги по выгрузке">
          <div className="ppv-list-controls">
            <label>Покупка<select value={status} onChange={event=>{setStatus(event.target.value as typeof status);setLimit(40);clearChat();setSelection(null);}}><option value="unpaid">Без покупки</option><option value="paid">Куплено</option><option value="unknown">Нет статуса</option><option value="all">Все PPV</option></select></label>
            <label>Анкета<select value={accountFilter} onChange={event=>{setAccountFilter(event.target.value);setLimit(40);clearChat();setSelection(null);}}><option value="">Все анкеты</option>{accountNames.map(name=><option key={name}>{name}</option>)}</select></label>
            {!focusOperator&&<label>Чаттер<select value={sender} onChange={event=>{setSender(event.target.value);setLimit(40);clearChat();setSelection(null);}}><option value="">Все чаттеры</option>{senders.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>}
            <label>Найти фана<span className="ppv-search"><Search size={14}/><input value={search} placeholder="Имя или ID" onChange={event=>{setSearch(event.target.value);setLimit(40);clearChat();setSelection(null);}}/></span></label>
          </div>
          <p className="ppv-list-count">Диалоги · {grouped.length} <span>Попытки · {attempts.length}</span></p>
          <div className="ppv-chat-list">{grouped.slice(0,limit).map(group=>{
            const row=group.attempts[0];
            return <button type="button" className="ppv-chat-row" key={group.key} aria-pressed={selectedGroup?.key===group.key} onClick={()=>choose(row)}>
              <span><strong>{row.fan}</strong><small>{row.account} · {row.sender}</small></span><span><b>{money.format(row.price)}</b><small>{group.attempts.every(attempt=>notes[attempt.key]?.checked)?'Проверено':group.attempts.length>1?`PPV · ${group.attempts.length}`:dateTime.format(row.sentAt)}</small></span>
            </button>;
          })}
          {grouped.length>limit&&<button type="button" className="ct-button" onClick={()=>setLimit(current=>current+40)}>Показать ещё</button>}
          {!grouped.length&&<p className="ppv-empty">{inRange.length?'По этим фильтрам PPV нет.':'За выбранную смену в файле нет платных сообщений.'}</p>}</div>
        </section>
        <section className="ppv-detail" aria-label="Просмотр диалога">
          {selected && selectedGroup ? <>
            <header><div><h3>{selected.fan}</h3><p>{selected.account} · {selected.sender} · {dateTime.format(selected.sentAt)}</p></div><Badge status={selected.purchase}/></header>
            <div className="ppv-attempts" aria-label="Попытки в диалоге">{selectedGroup.attempts.map(row=><button type="button" key={row.key} className="ct-button" aria-pressed={row.key===selected.key} onClick={()=>choose(row)}>{money.format(row.price)} · {dateTime.format(row.sentAt)}</button>)}</div>
            <div className="ppv-open">
              <label>Анкета OnlyMonster{onlyFansAccounts.length?<select value={chosenAccount} onChange={event=>{clearChat();setChosenAccount(event.target.value);}}><option value="">Выберите анкету</option>{onlyFansAccounts.map(account=><option key={account.id} value={account.id}>{account.name}</option>)}</select>:<input inputMode="numeric" value={chosenAccount} onChange={event=>{clearChat();setChosenAccount(event.target.value.trim());}}/>}</label>
              <label>ID фана<input inputMode="numeric" value={fanInput} readOnly={!!selected.fanId} onChange={event=>{clearChat();setFanInput(event.target.value.trim());}}/></label>
              <button type="button" className="ct-button ct-button-primary" disabled={loading||!validOnlyMonsterId(chosenAccount)||!validOnlyFansId(fanInput)} onClick={()=>void openConversation()}><MessageCircle size={16}/>{loading?'Загрузка…':'Открыть диалог'}</button>
            </div>
            <p className="ppv-read-note">OnlyFans отметит диалог прочитанным при открытии.</p>
            {chatError&&<p className="ppv-notice" role="alert">{chatError}</p>}
            {chat&&<Conversation chat={chat} attempt={selected}/>}
            <div className="ppv-note"><label>Заметка для чаттера<textarea maxLength={1000} value={note.text} onChange={event=>saveNote({...note,text:event.target.value})} placeholder="Что обсудить по этому диалогу"/></label>
              <div><label><input type="checkbox" checked={note.checked} onChange={event=>saveNote({...note,checked:event.target.checked})}/> Проверено</label>
                <button type="button" className="ct-button" disabled={!note.text.trim()} onClick={()=>void copyNote()}><ClipboardCheck size={15}/>Скопировать заметку</button>
                {copyState&&<span role="status">{copyState}</span>}
              </div>
            </div>
          </> : <p className="ppv-empty">Выберите диалог для разбора.</p>}
        </section>
      </div>}
      {!file&&<p className="ppv-empty">Загрузите платные сообщения из Message Tracker за нужную смену. Файл обрабатывается в этой вкладке.</p>}
    </div>}
  </dialog>;
}
