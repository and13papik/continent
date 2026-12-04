import type { AppState, ShiftType } from './types';
import { isShiftReportModel } from './shiftReportModels.js';

export const kyivDate = (now = new Date()) => new Intl.DateTimeFormat('en-CA', {timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);

export function assignmentConflict(state: AppState, model: string, shift: ShiftType, operator: string): string | null {
  const period = state.accountingPeriods.find(p => p.id === state.selectedPeriodId);
  if (!period || period.status === 'closed') return 'Закрытый период нельзя редактировать.';
  const rows = state.rosterData || [];
  if (operator === 'ДЫРКА' || rows.some(e => e.periodId === period.id && e.shift === shift && e.operator === operator && e.models.includes(model))) return null;
  for (const p of state.accountingPeriods.filter(p => p.status === 'open' && p.startAt >= period.startAt)) {
    const models = new Set(rows.filter(e => e.periodId === p.id && e.shift === shift && e.operator === operator).flatMap(e => e.models).filter(m => m !== model));
    if (models.size >= 2) {
      const visible = [...models].filter(isShiftReportModel);
      const assignments = visible.length === models.size ? visible.join(', ') : `${models.size} анкеты`;
      return `${operator}: в периоде «${p.label}» уже назначены ${assignments}. Сначала освободите одну анкету. Состав не изменён.`;
    }
  }
  return null;
}

export function internshipDays(state: AppState, operator: string): string[] {
  return [...new Set((state.operatorWorkDays || []).filter(d => d.operator === operator).map(d => d.date))].sort();
}

export function isRosterTrainee(state: AppState, operator: string, includeUnverifiedInternships = false): boolean {
  if (!includeUnverifiedInternships && (!operator || operator === 'СТАЖЕР' || operator === 'ДЫРКА')) return false;
  const explicit = state.operatorInternships?.find(r => r.operator === operator);
  if (explicit) return explicit.active;
  if (operator === 'СТАЖЕР') return true;
  // An old assignment flag alone can be carried across months long after onboarding.
  return (includeUnverifiedInternships || !!state.operatorWorkDays?.some(day => day.operator === operator)) &&
    (state.rosterData || []).some(r => r.periodId === state.selectedPeriodId && r.operator === operator && r.isTrainee);
}

export const rosterTraineeLabel = (days: number) => `Стажёр · ${days}/7`;

export function confirmWorkDay(state: AppState, operator: string, date: string, now = new Date()): AppState {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date || date > kyivDate(now)) throw new Error('Выберите существующую дату не позже сегодняшней.');
  if (internshipDays(state, operator).includes(date)) return state;
  return {...state, operatorWorkDays:[...(state.operatorWorkDays || []), {id:`workday:${operator}:${date}:${now.getTime()}`,operator,date,updatedAt:now.toISOString()}]};
}
