import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { calculateOwnerFinancials } from '../financialCalculations';
import { fixture, income } from '../syncTestFixtures';
import type { AppState, OperationRecord } from '../types';
import Operations from './Operations';

vi.mock('react-dom', () => ({ createPortal: (children: React.ReactNode) => children }));

let renderer: TestRenderer.ReactTestRenderer | undefined;
let state: AppState;

function renderOperations() {
  function Harness() {
    const [current, setCurrent] = React.useState(state);
    return <Operations state={current} updateState={update => {
      state = update(state);
      setCurrent(state);
    }} />;
  }
  act(() => {
    renderer = TestRenderer.create(<Harness />, {
      createNodeMock: element => element.type === 'dialog' ? { showModal() {}, close() {} } : null,
    });
  });
  return renderer!.root;
}

function change(field: TestRenderer.ReactTestInstance, value: string) {
  act(() => field.props.onChange({ target: { value } }));
}

function submit(form: TestRenderer.ReactTestInstance) {
  act(() => form.props.onSubmit({ preventDefault() {} }));
}

const orphanRefund: OperationRecord = {
  id: 'legacy-refund', periodId: 'period', operator: 'Admin', date: '2026-10-13',
  amount: 12.5, type: 'refund', platform: 'onlyFans', comment: 'Refund',
  createdAt: '2026-10-13T10:00:00Z',
};

beforeEach(() => {
  vi.stubGlobal('document', { activeElement: null, body: {} });
  state = fixture();
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

describe('refunds in the operations journal', () => {
  it('uses the account and operator from the refund date’s accounting period', () => {
    state.accountingPeriods[0].models = ['October account'];
    state.accountingPeriods.push({
      id: 'november', label: 'November', startAt: '2026-11-01T00:00:00Z',
      endAt: null, status: 'open', models: ['November account'], operators: ['November operator'],
    });
    const root = renderOperations();
    const newOperation = root.findAllByType('button').find(node => node.children.includes('Новая операция'))!;
    act(() => newOperation.props.onClick());
    const form = root.findByType('form');
    change(form.findByProps({ 'aria-label': 'Тип операции' }), 'refund');
    change(form.findByProps({ type: 'date' }), '2026-10-13');
    change(form.findByProps({ 'aria-label': 'Анкета' }), 'October account');
    change(form.findByProps({ type: 'date' }), '2026-11-02');
    expect(form.findByProps({ readOnly: true }).props.value).toBe('November');
    expect(form.findByProps({ 'aria-label': 'Анкета' }).props.value).toBe('');
    change(form.findByProps({ 'aria-label': 'Оператор' }), 'November operator');
    change(form.findByProps({ 'aria-label': 'Платформа' }), 'paypal');
    change(form.findByProps({ type: 'number' }), '12.50');
    submit(form);
    expect(state.operationsData).toEqual([]);
    change(form.findByProps({ 'aria-label': 'Анкета' }), 'November account');
    submit(form);
    expect(state.operationsData).toHaveLength(1);
    expect(state.operationsData[0]).toMatchObject({
      type: 'refund', periodId: 'november', model: 'November account', operator: 'November operator',
      amount: 12.5, platform: 'paypal', date: '2026-11-02',
    });
  });

  it('links an older refund on the same record and deducts its commission from the model once', () => {
    state.incomeData = [income('record')];
    state.operationsData = [orphanRefund];
    const before = calculateOwnerFinancials(state, 'period');
    const root = renderOperations();
    expect(root.findAllByType('span').some(node => node.children.includes('Анкета возврата не указана'))).toBe(true);
    act(() => root.findByProps({ 'aria-label': 'Редактировать операцию legacy-refund' }).props.onClick());
    const form = root.findByType('form');
    submit(form);
    expect(state.operationsData).toEqual([orphanRefund]);
    change(form.findByProps({ 'aria-label': 'Анкета возврата' }), 'Model');
    submit(form);
    expect(state.operationsData).toHaveLength(1);
    expect(state.operationsData[0]).toMatchObject({ ...orphanRefund, model: 'Model' });
    expect(calculateOwnerFinancials(state, 'period')).toMatchObject({
      grossTotal: before.grossTotal, staffAccrued: before.staffAccrued, modelAccrued: 21.875,
    });
  });

  it('keeps closed refund records read-only', () => {
    state.accountingPeriods[0].status = 'closed';
    state.operationsData = [orphanRefund];
    const root = renderOperations();
    expect(root.findByProps({ 'aria-label': 'Редактировать операцию legacy-refund' }).props.disabled).toBe(true);
  });
});
