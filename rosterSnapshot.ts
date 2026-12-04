import type { AppState, ShiftType } from './types';
import { internshipDays, isRosterTrainee } from './rosterRules.js';
import { isShiftReportModel } from './shiftReportModels.js';

export const rosterShifts: {type:ShiftType;label:string;time:string}[] = [
  {type:'morning',label:'Утро',time:'08:00–14:00'}, {type:'day',label:'День',time:'14:00–20:00'},
  {type:'evening',label:'Вечер',time:'20:00–02:00'}, {type:'night',label:'Ночь',time:'02:00–08:00'},
];

/** One canonical representation for freshness checks and server rendering. */
export function rosterSnapshot(state: AppState, periodId: string, {includeHiddenModels = false, includeUnverifiedInternships = false} = {}) {
  const period = state.accountingPeriods.find(p => p.id === periodId);
  if (!period) throw new Error('Период не найден');
  const entries = (state.rosterData || []).filter(r => r.periodId === periodId);
  const assessments = (state.operatorAssessments || []).filter(a => a.periodId === periodId);
  const models = [...new Set([...(period.models || state.models), ...entries.flatMap(r => r.models)])]
    .filter(model => includeHiddenModels || isShiftReportModel(model));
  const periodState = {...state, selectedPeriodId:periodId};
  const group = (model: string) => state.priorityModels?.includes(model) ? 0 : state.inactiveModels?.includes(model) ? 2 : 1;
  return {periodId, label:period.label, rows:models.sort((a,b) => group(a)-group(b)).map(model => ({model, group:group(model), cells:rosterShifts.map(shift => {
    const entry = entries.find(r => r.shift === shift.type && r.models.includes(model));
    const operator = entry?.operator || '';
    const assessment = assessments.find(a => a.operator === operator && a.modelName === model) || assessments.find(a => a.operator === operator && !a.modelName);
    const days = internshipDays(state,operator).length;
    return {operator, status:assessment?.status || 'none', trainee:isRosterTrainee(periodState,operator,includeUnverifiedInternships), internshipConfirmed:!!state.operatorInternships?.some(r=>r.operator===operator) || days>0, days};
  })}))};
}
