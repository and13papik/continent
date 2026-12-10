import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Reports from './Reports';
import { fixture, income } from '../syncTestFixtures';
import { calculateOwnerFinancials } from '../financialCalculations';

vi.mock('motion/react', async () => {
  const { createElement, Fragment } = await import('react');
  return {
    AnimatePresence: Fragment,
    motion: { div: ({ children, initial, animate, exit, transition, ...props }: any) => createElement('div', props, children) },
  };
});
vi.mock('recharts', async importOriginal => ({
  ...await importOriginal<typeof import('recharts')>(),
  ResponsiveContainer: () => null,
}));

let renderer: TestRenderer.ReactTestRenderer | undefined;
afterEach(() => { if (renderer) act(() => renderer?.unmount()); renderer = undefined; });

describe('refund from the operator profile', () => {
  it('requires an account and uses the selected account in both commission calculations', () => {
    let state = fixture();
    state.accountingPeriods[0].models = ['New account'];
    state.incomeData = [income('record')];
    function Harness() {
      const [current, setCurrent] = React.useState(state);
      return <Reports state={current} selectedOperator="Admin" setSelectedOperator={() => {}} onBack={() => {}}
        onPay={() => {}} payDisabled={false} updateState={update => { state = update(state); setCurrent(state); }} />;
    }
    act(() => { renderer = TestRenderer.create(<Harness />); });
    const root = renderer!.root;
    const button = (text: string) => root.findAllByType('button').find(node => node.children.includes(text))!;
    const submit = () => root.findByType('form').props.onSubmit({preventDefault() {}});

    act(() => button('Коррекция').props.onClick());
    expect(root.findAllByProps({'aria-label':'Анкета'})).toHaveLength(0);
    act(() => button('Возврат').props.onClick());
    const model = root.findByProps({'aria-label':'Анкета'});
    expect(model.props.required).toBe(true);
    expect(model.findAllByType('option').map(option => option.props.value)).toEqual(['', 'New account', 'Model']);

    act(() => root.findByType('form').findAllByType('input').find(node => node.props.type === 'number')!.props.onChange({target:{value:'12.50'}}));
    act(submit);
    expect(state.operationsData).toEqual([]);
    act(() => model.props.onChange({target:{value:'Model'}}));
    act(() => root.findByProps({'aria-label':'Платформа'}).props.onChange({target:{value:'onlyFans'}}));
    const dateField = root.findByProps({'aria-label':'Дата возврата'});
    act(() => dateField.props.onChange({target:{value:'2026-11-13'}}));
    act(submit);
    expect(state.operationsData).toEqual([]);
    expect(root.findByProps({role:'alert'}).children.join('')).toContain('October');
    act(() => dateField.props.onChange({target:{value:'2026-10-13'}}));
    act(submit);
    expect(state.operationsData).toHaveLength(1);
    expect(state.operationsData[0]).toMatchObject({type:'refund',operator:'Admin',periodId:'period',date:'2026-10-13',model:'Model',platform:'onlyFans',amount:12.5});
    expect(calculateOwnerFinancials(state,'period')).toMatchObject({staffAccrued:17.5,modelAccrued:21.875});
    expect(root.findAllByType('h5').some(node => node.children.includes('Возврат · Model'))).toBe(true);
  });
});
