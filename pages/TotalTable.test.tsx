import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import TestRenderer, { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TotalTable from './TotalTable';
import { fixture } from '../syncTestFixtures';
import { startNextPeriod } from '../accountingPeriods';
import { saveMonthlyPlan } from '../monthSetup';
import { closedPeriodChanges } from '../closedPeriods';
import type { AppState } from '../types';

vi.mock('html2canvas', () => ({default:vi.fn()}));
let renderer:TestRenderer.ReactTestRenderer;
afterEach(()=>{if(renderer)act(()=>renderer.unmount());vi.useRealTimers();});

describe('Total Table period selection',()=>{
  it('switches date and plan together, adds only the new month and preserves archived balances',()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date('2026-10-15T12:00:00Z'));
    let state=saveMonthlyPlan(fixture(),'period','Model',6800,new Date());
    state.totalTableEntries![0].night.balance=222;
    let change:(fn:(p:AppState)=>AppState)=>void;
    function Harness(){const [value,setValue]=React.useState(state);change=fn=>setValue(prev=>{const next=fn(prev);expect(closedPeriodChanges(prev,next)).toEqual([]);state=next;return next;});return <MemoryRouter><TotalTable state={value} updateState={fn=>change(fn)}/></MemoryRouter>;}
    act(()=>{renderer=TestRenderer.create(<Harness/>);});
    const date=()=>renderer.root.findByProps({'aria-label':'Дата таблицы'});
    expect(date().props.value).toBe('2026-10-15');
    act(()=>change(prev=>startNextPeriod(prev,'period',true)));
    expect(date().props.value).toBe('2026-11-01');expect(state.totalTableEntries).toHaveLength(1);
    act(()=>change(prev=>saveMonthlyPlan(prev,prev.selectedPeriodId,'Model',12000,new Date())));
    expect(state.totalTableEntries).toHaveLength(2);expect(state.totalTableEntries![1].night.goal).toBe(100);
    expect(state.totalTableEntries![0].night.balance).toBe(222);
    act(()=>date().props.onChange({target:{value:'2026-11-02'}}));
    expect(state.totalTableEntries).toHaveLength(3);expect(state.totalTableEntries![2].periodId).toBe(state.selectedPeriodId);
    act(()=>date().props.onChange({target:{value:'2026-10-30'}}));expect(date().props.value).toBe('2026-11-02');
    act(()=>change(prev=>({...prev,selectedPeriodId:'period'})));expect(date().props.value).toBe('2026-10-15');expect(state.totalTableEntries).toHaveLength(3);
  });
  it('keeps entered rows visible after clearing a plan',()=>{
    let state=saveMonthlyPlan(fixture(),'period','Model',6800,new Date('2026-10-15T12:00:00Z'));
    state=saveMonthlyPlan(state,'period','Model',null,new Date('2026-10-15T12:00:00Z'));
    vi.useFakeTimers();vi.setSystemTime(new Date('2026-10-15T12:00:00Z'));
    act(()=>{renderer=TestRenderer.create(<MemoryRouter><TotalTable state={state} updateState={()=>{throw Error('Unexpected mutation');}}/></MemoryRouter>);});
    expect(renderer.root.findAllByType('input').some(input=>input.props.value==='Model')).toBe(true);
  });
});
