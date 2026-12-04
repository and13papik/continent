import {isShiftReportModel} from './shiftReportModels.js';

export const ROSTER_HISTORY_COLLECTIONS = ['rosterData','operatorAssessments','operatorInternships','operatorWorkDays','priorityModels','inactiveModels','accountingPeriods'] as const;
export interface RosterHistoryEvent { id:string; at:string; actor:string; role:string; title:string; context:string; periodId:string|null; changes:{field:string;before:string;after:string}[] }
const labels:Record<string,string>={rosterData:'Назначение на смену',operatorAssessments:'Оценка оператора',operatorInternships:'Статус стажировки',operatorWorkDays:'Подтверждение рабочего дня',priorityModels:'Приоритетные анкеты',inactiveModels:'Анкеты без чаттеров',accountingPeriods:'Состав периода'};
const fields:Record<string,string[]>={rosterData:['operator','shift','models','isTrainee'],operatorAssessments:['operator','modelName','status','comment'],operatorInternships:['operator','active'],operatorWorkDays:['operator','date'],accountingPeriods:['models','operators']};
const names:Record<string,string>={operator:'Оператор',shift:'Смена',models:'Анкеты',operators:'Операторы',isTrainee:'Отметка стажёра',modelName:'Анкета',status:'Оценка',comment:'Комментарий',active:'Стажировка',date:'Рабочий день'};
const values:Record<string,string>={morning:'Утро',day:'День',evening:'Вечер',night:'Ночь',good:'Хороший',average:'Средний',bad:'Плохой',deadline:'Дедлайн',replace:'Заменить',none:'Без оценки'};
const display=(v:unknown,field:string):string=>v==null?'—':Array.isArray(v)?v.filter(x=>typeof x==='string').join(', ')||'—':typeof v==='boolean'?(v?'Да':'Нет'):typeof v==='string'?(['shift','status'].includes(field)?values[v]||v:v):'—';
function visibleRosterValue(collection:string, value:any) {
  if(collection==='operatorAssessments' && typeof value?.modelName==='string' && !isShiftReportModel(value.modelName)) return null;
  if(Array.isArray(value)) return value.filter(name=>typeof name!=='string' || isShiftReportModel(name));
  if(!Array.isArray(value?.models)) return value;
  const models=value.models.filter((name:unknown)=>typeof name!=='string' || isShiftReportModel(name));
  if(collection==='rosterData' && value.models.length && !models.length) return null;
  return {...value,models};
}
/** Whitelist the response itself, not just the database query: period rows contain owner finance settings. */
export function rosterHistoryEvent(row:any):RosterHistoryEvent|null {
  if(!(ROSTER_HISTORY_COLLECTIONS as readonly string[]).includes(row.collection)) return null;
  const keys=fields[row.collection];
  const b=visibleRosterValue(row.collection,row.before_value),a=visibleRosterValue(row.collection,row.after_value);
  const changes=keys?keys.filter(k=>JSON.stringify(b?.[k])!==JSON.stringify(a?.[k])).map(k=>({field:names[k],before:display(b?.[k],k),after:display(a?.[k],k)})):
    JSON.stringify(b)!==JSON.stringify(a)?[{field:'Анкеты',before:display(b,'models'),after:display(a,'models')}]:[];
  if(!changes.length) return null;
  const context=row.collection==='rosterData'?[display(a?.models ?? b?.models,'models'),display(a?.shift ?? b?.shift,'shift')].join(' · '):
    ['operatorAssessments','operatorInternships','operatorWorkDays'].includes(row.collection)?[a?.operator ?? b?.operator,a?.modelName ?? b?.modelName].filter(v=>typeof v==='string').join(' · '):'';
  return {id:String(row.id),at:row.created_at,actor:row.actor_username,role:row.actor_role,title:`${row.action==='create'?'Добавлено':row.action==='delete'?'Удалено':'Изменено'} · ${labels[row.collection]}`,context,periodId:row.period_id || null,changes};
}
