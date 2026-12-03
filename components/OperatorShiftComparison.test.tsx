import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import Comparison, { shiftChange } from './OperatorShiftComparison';
import { aggregateShiftOperators, operatorIsInactive, type OperatorShiftReport } from '../operatorShiftMetrics';

const operator = aggregateShiftOperators([{user_id: 1, messages_count: 100, paid_messages_count: 10, sold_messages_count: 2, sold_messages_price_sum: 50, sold_posts_price_sum: 0, tips_amount_sum: 0, reply_time_avg: 60}], [])[0];
const report: OperatorShiftReport = {success: true, date: '2026-12-02', shiftIndex: 2, generatedAt: '2026-12-03T08:00:00Z', range: {start: '2026-12-02T06:00:00Z', end: '2026-12-02T12:00:00Z', label: '08:00–14:00'}, complete: true, partial: false, warnings: [], accounts: [], operators: [operator]};
const previous = {...report, date: '2026-12-01', range: {...report.range, start: '2026-12-01T06:00:00Z', end: '2026-12-01T12:00:00Z'}};
let renderer: TestRenderer.ReactTestRenderer;
afterEach(() => { if(renderer) act(() => renderer.unmount()); vi.unstubAllGlobals(); });
const mount = async (value = report) => act(async () => {renderer = TestRenderer.create(<Comparison report={value} operator={operator} formatDuration={value => String(value ?? '—')}/>);});

it('fetches comparison only on explicit click, through the manual-report endpoint', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(previous))));
  await mount(); expect(fetch).not.toHaveBeenCalled();
  await act(async () => {renderer.root.findByType('button').props.onClick();});
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain('resource=shift-operators&date=2026-12-01&shift=2');
  expect(renderer.root.findAllByType('dd')).toHaveLength(4);
});
it('does not request comparisons for unfinished or partial shifts', async () => {
  vi.stubGlobal('fetch', vi.fn());
  await mount({...report, complete: false}); expect(renderer.root.findAllByType('button')).toHaveLength(0);
  act(() => renderer.update(<Comparison report={{...report, partial: true}} operator={operator} formatDuration={String}/>));
  expect(renderer.root.findAllByType('button')).toHaveLength(0); expect(fetch).not.toHaveBeenCalled();
});
it.each([
  {...previous, partial: true},
  {...previous, range: {...previous.range, end: '2026-12-01T11:00:00Z'}},
])('rejects partial or unequal-duration baselines', async value => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(value))));
  await mount(); await act(async () => {renderer.root.findByType('button').props.onClick();});
  expect(renderer.root.findByProps({role: 'alert'}).children.join('')).toContain('полные смены');
  expect(renderer.root.findAllByType('dd')).toHaveLength(0);
});
it('does not invent zeroes for operators absent from the previous report', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({...previous, operators: []}))));
  await mount(); await act(async () => {renderer.root.findByType('button').props.onClick();});
  expect(renderer.root.findAllByType('dd')).toHaveLength(0);
  expect(JSON.stringify(renderer.toJSON())).toContain('Это не означает нулевые');
  expect(shiftChange(20, 0)).toBe('Ранее — 0'); expect(shiftChange(20, null)).toBe('Нет данных'); expect(shiftChange(30, 20)).toBe('+50%');
});
it('aborts comparison when its drawer unmounts', async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  await mount(); act(() => { void renderer.root.findByType('button').props.onClick(); });
  const signal = vi.mocked(fetch).mock.calls[0][1]?.signal;
  act(() => renderer.unmount()); expect(signal?.aborted).toBe(true);
});
it('distinguishes an unmeasured zero reply time from a measured immediate reply', () => {
  const aggregate = (row: Record<string, unknown>) => aggregateShiftOperators([{user_id: 1, ...row}], [])[0].reply_time_avg;
  expect(aggregate({reply_time_avg: 0})).toBeNull();
  expect(aggregate({reply_time: 0})).toBeNull();
  expect(aggregate({reply_time_avg: 60, reply_time_count: 0})).toBeNull();
  expect(aggregate({reply_time_avg: 0, reply_time_count: 2})).toBe(0);
  expect(aggregate({reply_time_avg: 60})).toBe(60);
  expect(aggregateShiftOperators([{user_id: 1, reply_time_avg: 0, reply_time_count: 0}, {user_id: 1, reply_time_avg: 60, reply_time_count: 2}], [])[0].reply_time_avg).toBe(60);
});
it('does not hide operators with sales but no messages or with missing activity data', () => {
  const empty = {messages_count: 0, paid_messages_count: 0, sold_messages_count: 0, earnings: 0};
  expect(operatorIsInactive(empty)).toBe(true);
  expect(operatorIsInactive({...empty, earnings: 10})).toBe(false);
  expect(operatorIsInactive({...empty, messages_count: null})).toBe(false);
});
