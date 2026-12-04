import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Roster from './Roster';
import { fixture } from '../syncTestFixtures';
import { closedPeriodChanges } from '../closedPeriods';
import type { AppState, RosterEntry } from '../types';

vi.mock('react-dom', () => ({ createPortal: (children: React.ReactNode) => children }));
vi.mock('html2canvas', () => ({ default: vi.fn() }));

let renderer: TestRenderer.ReactTestRenderer;
let state: AppState;
const entry = (id: string, periodId: string, models: string[], operator = 'Admin'): RosterEntry => ({
  id, periodId, models, operator, date: 'monthly', shift: 'morning', createdAt: '2026-10-01T00:00:00Z',
});
function Harness() {
  const [current, setCurrent] = React.useState(state);
  return <Roster state={current} updateState={updater => {
    const next = updater(current);
    expect(closedPeriodChanges(current, next)).toEqual([]);
    state = next;
    setCurrent(next);
    return true;
  }} />;
}
const button = (text: string) => renderer.root.findAllByType('button').find(node => node.children.includes(text))!;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal('document', { activeElement: null, body: {} });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({success:true, rosterState:{status:'ok'}}))));
  state = fixture();
  state.operators = ['Admin', 'Replacement'];
  state.accountingPeriods.push({id:'archive',label:'August',startAt:'2026-08-01T00:00:00Z',endAt:'2026-08-31T23:59:59Z',status:'closed'});
  state.rosterData = [entry('current','period',['Model']),entry('archived-empty','archive',[]),entry('archived-assigned','archive',['Model']),entry('unrelated-empty','period',[],'Other')];
  await act(async () => {renderer = TestRenderer.create(<Harness />, {createNodeMock: element => element.type === 'dialog' ? {showModal(){},close(){}} : null});});
});
afterEach(() => {act(() => renderer.unmount());vi.useRealTimers();vi.unstubAllGlobals();});

describe('roster assignment edits preserve unrelated history', () => {
  it('does not show carried-over trainee flags and lets an admin start and stop internship tracking',async()=>{
    act(()=>renderer.unmount());state.rosterData![0].isTrainee=true;
    await act(async()=>{renderer=TestRenderer.create(<Harness/>,{createNodeMock:element=>element.type==='dialog'?{showModal(){},close(){}}:null});});
    const cell=()=>renderer.root.findByProps({'aria-label':'Model, Утро: Admin'});
    const labels=()=>cell().findAllByType('span').filter(node=>node.props.className?.includes('is-trainee'));
    expect(labels()).toHaveLength(0);
    act(()=>cell().props.onClick());act(()=>button('Поставить статус').props.onClick());
    const status=()=>renderer.root.findByProps({type:'checkbox'});
    expect(status().props.checked).toBe(false);
    act(()=>status().props.onChange({target:{checked:true}}));
    expect(labels()[0].children).toContain('Стажёр · 0/7');
    act(()=>status().props.onChange({target:{checked:false}}));
    expect(labels()).toHaveLength(0);
    expect(state.rosterData![0].isTrainee).toBe(true);
  });
  it('filters complete and vacant models without changing the saved roster',async()=>{
    act(()=>renderer.unmount());state.models=['Model','Full','Inactive','ЛЕВАЯ'];state.accountingPeriods[0].models=state.models;
    state.inactiveModels=['Inactive'];
    for(const shift of ['morning','day','evening','night'] as const) state.rosterData!.push({...entry(shift,'period',['Full']),shift});
    state.rosterData!.push(entry('hidden','period',['ЛЕВАЯ'],'Other'));
    state.operatorAssessments=[{id:'assessment',operator:'Admin',periodId:'period',modelName:'Full',status:'replace',updatedAt:''}];
    const before=structuredClone(state);
    await act(async()=>{renderer=TestRenderer.create(<Harness/>,{createNodeMock:element=>element.type==='dialog'?{showModal(){},close(){}}:null});});
    const summary=renderer.root.findByProps({'aria-label':'Обзор состава'}).findAllByType('button');
    const visible=()=>renderer.root.findAllByType('tr').filter(n=>n.props['data-model']&&!n.props.hidden).map(n=>n.props['data-model']);
    act(()=>summary[2].props.onClick());expect(visible()).toEqual(['Full']);
    act(()=>summary[3].props.onClick());expect(visible()).toEqual(['Model']);
    act(()=>summary[4].props.onClick());expect(visible()).toEqual(['Full']);
    act(()=>summary[0].props.onClick());expect(visible()).toEqual(['Model','Full','Inactive']);
    expect(state).toEqual(before);
  });
  it('keeps both existing models when a third is selected', async () => {
    act(() => renderer.unmount());
    state.rosterData!.push(entry('two-models','period',['First','Second'],'Replacement'));
    const before=structuredClone(state);
    await act(async () => {renderer=TestRenderer.create(<Harness />, {createNodeMock:element=>element.type==='dialog'?{showModal(){},close(){}}:null});});
    act(()=>renderer.root.findByProps({'aria-label':'Model, Утро: Admin'}).props.onClick());
    act(()=>button('Заменить оператора').props.onClick());
    const choice=renderer.root.findAllByType('button').find(node=>node.props.className?.includes('ct-roster-pick') && node.findAllByType('strong').some(n=>n.children.includes('Replacement')))!;
    act(()=>choice.props.onClick());
    expect(renderer.root.findByProps({role:'alert'}).children.join('')).toContain('First, Second');
    expect(state).toEqual(before);
  });
  it('copies only to future open months and preserves closed history',()=>{
    const before=structuredClone(state);
    act(()=>button('На будущие месяцы').props.onClick());
    expect(state).toEqual(before);
  });
  it('replaces an operator without deleting empty records in closed or unrelated periods', () => {
    const before = structuredClone(state);
    act(() => renderer.root.findByProps({'aria-label':'Model, Утро: Admin'}).props.onClick());
    act(() => button('Заменить оператора').props.onClick());
    const choice = renderer.root.findAllByType('button').find(node => node.props.className?.includes('ct-roster-pick') && node.findAllByType('strong').some(n => n.children.includes('Replacement')))!;
    act(() => choice.props.onClick());
    expect(state.rosterData?.find(e => e.periodId === 'period' && e.models.includes('Model'))?.operator).toBe('Replacement');
    expect(state.deletedIds).toContain('current');
    for (const id of ['archived-empty','archived-assigned','unrelated-empty']) expect(state.rosterData?.find(e => e.id === id)).toEqual(before.rosterData?.find(e => e.id === id));
  });
  it('clears only the chosen assignment and retains the archived empty row', () => {
    const before = structuredClone(state);
    act(() => renderer.root.findByProps({'aria-label':'Model, Утро: Admin'}).props.onClick());
    act(() => button('Убрать из смены').props.onClick());
    expect(state.rosterData?.some(e => e.id === 'current')).toBe(false);
    expect(state.rosterData).toEqual(before.rosterData?.filter(e => e.id !== 'current'));
    expect(state.deletedIds).toEqual(['current']);
  });
});
