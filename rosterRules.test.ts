import {describe,it,expect} from 'vitest';
import {fixture} from './syncTestFixtures';
import {assignmentConflict,confirmWorkDay,internshipDays,isRosterTrainee} from './rosterRules';
import {adminView} from './stateAccess';

describe('roster safeguards',()=>{
  it('rejects a third model, including conflicts only in a future open month',()=>{
    const state=fixture();
    state.accountingPeriods.push({...state.accountingPeriods[0],id:'future',label:'Future',startAt:'2027-01-01'});
    state.rosterData=[{id:'one',periodId:'future',date:'monthly',shift:'day',operator:'A',models:['First','Second'],createdAt:''}];
    const before=structuredClone(state);
    expect(assignmentConflict(state,'Third','day','A')).toContain('First, Second');
    expect(assignmentConflict(state,'Second','day','A')).toBeNull();
    expect(assignmentConflict(state,'Third','night','A')).toBeNull();
    expect(state).toEqual(before);
  });
  it('counts explicit unique dates only and does not automatically graduate',()=>{
    let state=fixture();
    state.operatorInternships=[{id:'intern:A',operator:'A',active:true,updatedAt:''}];
    expect(internshipDays(state,'A')).toEqual([]);
    for(let i=1;i<=7;i++) state=confirmWorkDay(state,'A',`2026-10-0${i}`,new Date('2026-10-08'));
    expect(confirmWorkDay(state,'A','2026-10-01',new Date('2026-10-08'))).toBe(state);
    expect(internshipDays(state,'A')).toHaveLength(7);
    expect(isRosterTrainee(state,'A')).toBe(true);
    expect(isRosterTrainee(state,'New person')).toBe(false);
    expect(adminView(state).operatorWorkDays).toHaveLength(7);
    expect(state.incomeData).toEqual(fixture().incomeData);
  });
  it('ignores a carried-over trainee flag unless there are confirmed days or an explicit active status',()=>{
    let state=fixture();
    state.rosterData=[{id:'cloned',periodId:'period',date:'monthly',shift:'day',operator:'Admin',models:['Model'],createdAt:'',isTrainee:true}];
    expect(isRosterTrainee(state,'Admin')).toBe(false);
    expect(isRosterTrainee(state,'СТАЖЕР')).toBe(false);
    state=confirmWorkDay(state,'Admin','2026-10-01',new Date('2026-10-08'));
    expect(isRosterTrainee(state,'Admin')).toBe(true);
    state.operatorInternships=[{id:'finished',operator:'Admin',active:false,updatedAt:''},{id:'started',operator:'New',active:true,updatedAt:''}];
    expect(isRosterTrainee(state,'Admin')).toBe(false);
    expect(isRosterTrainee(state,'New')).toBe(true);
    expect(internshipDays(state,'Admin')).toEqual(['2026-10-01']);
  });
  it('rejects future and impossible dates',()=>{
    for(const date of ['2026-02-30','2026-10-09','yesterday']) expect(()=>confirmWorkDay(fixture(),'A',date,new Date('2026-10-08T10:00:00Z'))).toThrow();
  });
});
