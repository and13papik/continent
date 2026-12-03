import type { AccountingPeriod, AppState, DailyTotalEntry } from './types';
import { monthKey } from './accountingPeriods';

export const tableShifts = ['night', 'morning', 'day', 'evening'] as const;
export const periodPlans = (state: AppState, period: AccountingPeriod) => period.modelMonthlyPlans ?? state.modelMonthlyPlans ?? {};
export const plannedModels = (state: AppState, period: AccountingPeriod) => {
  const plans = periodPlans(state, period);
  const hidden = new Set((state.inactiveModels || []).map(name => name.trim()));
  return [...new Set((period.models ?? state.models).map(name => name.trim()))]
    .filter(name => name && !hidden.has(name) && Number.isFinite(plans[name]) && plans[name] > 0);
};

export function tableDateForPeriod(period: AccountingPeriod, now = new Date()): string {
  // Keep the existing accounting-day boundary at 03:00 Kyiv.
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const part = (key: string) => parts.find(item => item.type === key)!.value;
  const day = new Date(`${part('year')}-${part('month')}-${part('day')}T00:00:00Z`);
  if (Number(part('hour')) < 3) day.setUTCDate(day.getUTCDate() - 1);
  const date = day.toISOString().slice(0, 10), key = monthKey(period);
  return date.slice(0, 7) === key ? date : `${key}-01`;
}

export function dynamicShiftGoal(state: AppState, period: AccountingPeriod, model: string, date: string): number | null {
  const plan = periodPlans(state, period)[model.trim()];
  if (!Number.isFinite(plan) || plan < 0 || !dateInPeriod(period, date)) return null;
  const day = new Date(`${date}T00:00:00Z`);
  const remainingDays = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate() - day.getUTCDate() + 1;
  const earned = (state.incomeData || []).filter(row => row.periodId === period.id && row.model.trim() === model.trim() && row.date < date)
    .reduce((sum, row) => sum + (row.onlyFans || 0), 0);
  return Math.round(Math.max(0, plan - earned) / (remainingDays * 4));
}

export function dateInPeriod(period: AccountingPeriod, date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && date.slice(0, 7) === monthKey(period)
    && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
}

/** Add missing rows only. Never copy balances or recreate a deliberately removed day. */
export function ensurePlannedTableRows(state: AppState, periodId: string, date: string, now = new Date().toISOString()): AppState {
  const period = state.accountingPeriods.find(item => item.id === periodId);
  if (!period || period.status !== 'open' || !dateInPeriod(period, date)) return state;
  const rows = state.totalTableEntries || [], ids = new Set(rows.map(row => row.id));
  const existing = new Set(rows.filter(row => row.periodId === periodId && row.date === date).map(row => row.modelName.trim()));
  const deleted = new Set(state.deletedIds);
  const added: DailyTotalEntry[] = [];
  for (const modelName of plannedModels(state, period)) {
    if (existing.has(modelName)) continue;
    const id = `planned:${periodId}:${date}:${encodeURIComponent(modelName)}`;
    const legacyId = `entry-${date}-${modelName.replace(/\s+/g, '-').toLowerCase()}`;
    if (deleted.has(id) || deleted.has(legacyId) || ids.has(id)) continue;
    const goal = dynamicShiftGoal(state, period, modelName, date) ?? 0;
    added.push({ id, date, modelName, periodId, createdAt: now, updatedAt: now,
      night: { balance: undefined!, goal }, morning: { balance: undefined!, goal },
      day: { balance: undefined!, goal }, evening: { balance: undefined!, goal } });
  }
  return added.length ? { ...state, totalTableEntries: [...rows, ...added] } : state;
}

/** A committed plan creates its first/current-day row in the same cloud save. */
export function saveMonthlyPlan(state: AppState, periodId: string, model: string, value: number | null, now = new Date()): AppState {
  const period = state.accountingPeriods.find(item => item.id === periodId);
  if (!period || period.status !== 'open' || !(period.models ?? state.models).includes(model)
    || (value !== null && (!Number.isFinite(value) || value < 0))) return state;
  const plans = { ...periodPlans(state, period) };
  if (value === null) delete plans[model]; else plans[model] = value;
  if (JSON.stringify(plans) === JSON.stringify(periodPlans(state, period))) return ensurePlannedTableRows(state, periodId, tableDateForPeriod(period, now), now.toISOString());
  const stamp = now.toISOString();
  const updatedPeriod = { ...period, modelMonthlyPlans: plans, updatedAt: stamp,
    ...(period.setup ? { setup: { ...period.setup, plansConfirmedAt: undefined, rosterReviewedAt: undefined } } : {}) };
  const next = { ...state, accountingPeriods: state.accountingPeriods.map(item => item.id === periodId ? updatedPeriod : item),
    totalTableEntries: (state.totalTableEntries || []).map(row => {
      if (row.periodId !== periodId || row.modelName.trim() !== model.trim()) return row;
      const goal = dynamicShiftGoal(state, updatedPeriod, model, row.date);
      if (goal === null) return row;
      let updated = row;
      for (const shift of tableShifts) {
        // A filled shift (including an explicit zero) is historical data.
        if (row[shift]?.balance == null && row[shift]?.goal !== goal) updated = { ...updated, [shift]: { ...row[shift], goal }, updatedAt: stamp };
      }
      return updated;
    }) };
  return ensurePlannedTableRows(next, periodId, tableDateForPeriod(updatedPeriod, now), stamp);
}

export function confirmMonthSetup(state: AppState, periodId: string, step: 'plans' | 'roster', now = new Date().toISOString()): AppState {
  const period = state.accountingPeriods.find(item => item.id === periodId);
  if (!period?.setup || period.status !== 'open' || plannedModels(state, period).length === 0 || (step === 'roster' && !period.setup.plansConfirmedAt)) return state;
  const setup = period.setup;
  return { ...state, accountingPeriods: state.accountingPeriods.map(item => item.id === periodId ? { ...item, updatedAt: now,
    setup: { ...setup, [step === 'plans' ? 'plansConfirmedAt' : 'rosterReviewedAt']: now } } : item) };
}
