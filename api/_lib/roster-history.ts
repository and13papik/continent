import {json} from './auth.js';
import {getSupabaseCredentials} from './supabase.js';
import {ROSTER_HISTORY_COLLECTIONS,rosterHistoryEvent} from '../../rosterHistory.js';
export async function readRosterHistory(req:any,res:any) {
  const query=new URL(req.url,'https://dashboard.invalid').searchParams;
  const period=query.get('periodId'),cursor=query.get('cursor');
  if(!period || !/^[\w:-]{1,150}$/.test(period) || (cursor!==null && (!/^[1-9]\d{0,18}$/.test(cursor) || BigInt(cursor)>9223372036854775807n))) return json(res,400,{error:'Некорректный период или страница истории'});
  try {
    const creds=await getSupabaseCredentials();if(!creds) throw new Error();
    const url=new URL('/rest/v1/app_audit_events',creds.url);
    url.searchParams.set('select','id:id::text,created_at,actor_username,actor_role,collection,action,period_id,before_value,after_value');
    url.searchParams.set('collection',`in.(${ROSTER_HISTORY_COLLECTIONS.join(',')})`);
    url.searchParams.set('or',`(period_id.eq.${period},period_id.is.null)`);
    url.searchParams.set('order','id.desc');url.searchParams.set('limit','31');if(cursor)url.searchParams.set('id',`lt.${cursor}`);
    const r=await fetch(url,{headers:{apikey:creds.key,Authorization:`Bearer ${creds.key}`},signal:AbortSignal.timeout(12000),redirect:'error'});
    if(!r.ok) throw new Error();const rows=await r.json();
    if(!Array.isArray(rows) || rows.some(row=>typeof row.id!=='string'|| !/^[1-9]\d{0,18}$/.test(row.id))) throw new Error();
    return json(res,200,{events:rows.slice(0,30).map(rosterHistoryEvent).filter(Boolean),nextCursor:rows.length>30?rows[29].id:null});
  } catch {return json(res,502,{error:'История временно недоступна. Попробуйте ещё раз.'});}
}
