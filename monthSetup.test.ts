import { describe, expect, it } from 'vitest';
import { startNextPeriod } from './accountingPeriods';
import { closedPeriodChanges } from './closedPeriods';
import { mergeConcurrentStates } from './cloudSync';
import { fixture, income } from './syncTestFixtures';
import { confirmMonthSetup, dateInPeriod, dynamicShiftGoal, ensurePlannedTableRows, plannedModels, saveMonthlyPlan, tableDateForPeriod } from './monthSetup';

const now = new Date('2026-10-15T12:00:00Z');
const withPlan = () => saveMonthlyPlan(fixture(), 'period', 'Model', 6800, now);

describe('new month preparation', () => {
  it('creates a fresh plan checklist, copies the roster and never inherits legacy plans', () => {
    const state = fixture(); state.modelMonthlyPlans = { Model: 9999 };
    state.accountingPeriods[0].modelMonthlyPlans = { Model: 1234 };
    state.accountingPeriods[0].setup = {version:1,plansConfirmedAt:'old',rosterReviewedAt:'old'};
    state.rosterData = [{id:'r',periodId:'period',date:'monthly',shift:'night',operator:'Admin',models:['Model'],createdAt:'old'}];
    const next = startNextPeriod(state,'period',true,now.toISOString()), month=next.accountingPeriods[1];
    expect(month.modelMonthlyPlans).toEqual({}); expect(month.setup).toEqual({version:1});
    expect(plannedModels(next,month)).toEqual([]); expect(next.rosterData?.find(r=>r.periodId===month.id)?.operator).toBe('Admin');
    expect(startNextPeriod(next,'period').accountingPeriods).toEqual(next.accountingPeriods);
  });
  it('saves a plan and adds a row atomically, calculating only from this month’s OF income', () => {
    const state=fixture();state.incomeData=[{...income('earned'),onlyFans:3400,paypal:99999}, {...income('other-month'),periodId:'old',onlyFans:100000}];
    const next=saveMonthlyPlan(state,'period','Model',6800,now),row=next.totalTableEntries![0];
    expect(row.date).toBe('2026-10-15');expect(row.night.goal).toBe(50);expect(row.night.balance).toBeUndefined();
    expect(next.accountingPeriods[0].modelMonthlyPlans).toEqual({Model:6800});expect(next.incomeData).toEqual(state.incomeData);
    expect(ensurePlannedTableRows(next,'period','2026-10-15')).toBe(next);
    expect(saveMonthlyPlan(next,'period','Model',6800,now)).toBe(next);
  });
  it('keeps entered balances and their goals when updating plans, updates only unfilled shifts', () => {
    const state=withPlan(),row=state.totalTableEntries![0];row.night={balance:125,goal:100};row.morning={balance:0,goal:100};
    const next=saveMonthlyPlan(state,'period','Model',13600,now),updated=next.totalTableEntries![0];
    expect(updated.night).toEqual(row.night);expect(updated.morning).toEqual(row.morning);expect(updated.day.goal).toBe(200);
    expect(next.totalTableEntries).toHaveLength(1);
    const cleared=saveMonthlyPlan(next,'period','Model',null,now);expect(cleared.totalTableEntries).toEqual(next.totalTableEntries);
    expect(plannedModels(cleared,cleared.accountingPeriods[0])).toEqual([]);
  });
  it('never adds zero/invalid/hidden/unlisted plans or duplicates manual rows', () => {
    const state=fixture();state.models=['Model','Zero','Hidden','Invalid'];state.inactiveModels=['Hidden'];
    state.accountingPeriods[0].modelMonthlyPlans={Model:1240,Zero:0,Hidden:100,Invalid:NaN,Unlisted:100};
    const next=ensurePlannedTableRows(state,'period','2026-10-01');expect(next.totalTableEntries?.map(r=>r.modelName)).toEqual(['Model']);
    next.totalTableEntries![0].id='manual';expect(ensurePlannedTableRows(next,'period','2026-10-01')).toBe(next);
    expect(saveMonthlyPlan(state,'period','Model',-1,now)).toBe(state);expect(saveMonthlyPlan(state,'period','Model',Infinity,now)).toBe(state);
  });
  it('respects removal markers for both new and legacy row IDs but adds the next day', () => {
    for (const id of ['planned:period:2026-10-15:Model','entry-2026-10-15-model']) {
      const state=fixture();state.accountingPeriods[0].modelMonthlyPlans={Model:6800};state.deletedIds=[id];
      expect(ensurePlannedTableRows(state,'period','2026-10-15')).toBe(state);
      expect(ensurePlannedTableRows(state,'period','2026-10-16').totalTableEntries).toHaveLength(1);
    }
  });
  it('isolates dates, closed periods and balances across December → January', () => {
    const old=withPlan();old.accountingPeriods[0].startAt='2026-12-01T00:00:00Z';
    const state=startNextPeriod(old,'period',true,now.toISOString()),id=state.selectedPeriodId,period=state.accountingPeriods[1];
    expect(tableDateForPeriod(period,now)).toBe('2027-01-01');
    const next=saveMonthlyPlan(state,id,'Model',12400,now);expect(next.totalTableEntries!.at(-1)?.night.goal).toBe(100);
    expect(next.totalTableEntries!.at(-1)?.date).toBe('2027-01-01');expect(closedPeriodChanges(state,next)).toEqual([]);
    expect(saveMonthlyPlan(next,'period','Model',3,now)).toBe(next);
    expect(ensurePlannedTableRows(next,id,'2026-12-15')).toBe(next);
    expect(ensurePlannedTableRows(next,'period','2026-12-15')).toBe(next);
  });
  it('keeps the Kyiv accounting day and rejects impossible dates', () => {
    const p=fixture().accountingPeriods[0];
    expect(tableDateForPeriod(p,new Date('2026-10-14T23:30:00Z'))).toBe('2026-10-14');
    expect(tableDateForPeriod(p,new Date('2026-10-15T01:00:00Z'))).toBe('2026-10-15');
    expect(dateInPeriod(p,'2026-10-32')).toBe(false);expect(dateInPeriod(p,'2026-11-01')).toBe(false);
    expect(dynamicShiftGoal(withPlan(),p,'Model','2026-11-01')).toBeNull();
  });
  it('requires explicit plan and roster confirmation, retains state after refresh, resets after a plan change', () => {
    let state=startNextPeriod(fixture(),'period');const id=state.selectedPeriodId;
    expect(confirmMonthSetup(state,id,'plans')).toBe(state);
    state=saveMonthlyPlan(state,id,'Model',12000,now);expect(confirmMonthSetup(state,id,'roster')).toBe(state);
    state=confirmMonthSetup(state,id,'plans','plans-at');state=confirmMonthSetup(state,id,'roster','review-at');
    const restored=JSON.parse(JSON.stringify(state));expect(restored.accountingPeriods[1].setup.rosterReviewedAt).toBe('review-at');
    const changed=saveMonthlyPlan(restored,id,'Model',24000,now);expect(changed.accountingPeriods[1].setup?.plansConfirmedAt).toBeUndefined();
    expect(changed.accountingPeriods[1].setup?.rosterReviewedAt).toBeUndefined();
  });
  it('concurrent identical plan saves converge without duplicated rows', () => {
    const base=fixture(),left=saveMonthlyPlan(base,'period','Model',6800,now),right=saveMonthlyPlan(base,'period','Model',6800,now);
    const merged=mergeConcurrentStates(left,right,base,true);expect(merged.conflicts).toEqual([]);expect(merged.state.totalTableEntries).toHaveLength(1);
  });
});
