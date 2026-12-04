import { expect,it } from 'vitest';
import { evaluateModelAttention } from './modelAttention';
import type { DailyModelSales } from './modelMetrics';
import { offsetShiftDate } from './operatorHistory';

const today = '2026-12-04';
const account = {id:'5',name:'Model A',avatar:''};

function history(): DailyModelSales[] {
  const weekdays = [230,180,90,120,155,190,240];
  return Array.from({length:31},(_,index) => {
    const date = offsetShiftDate(today,index-31);
    const usual = weekdays[new Date(`${date}T12:00:00Z`).getUTCDay()];
    return {date,gross:usual+100,ppvGross:usual};
  });
}

it('uses four matching weekdays, ignores an exceptional baseline day, and keeps one signal per model', () => {
  const data = history();
  for (const day of data.slice(-3)) day.ppvGross -= 50;
  const outlier = data.find(day => day.date === '2026-11-26');
  if (outlier) outlier.ppvGross = 800;
  const result = evaluateModelAttention(account,data,today);
  expect(result.compared).toBe(true);
  expect(result.signal).toMatchObject({account,metric:'ppvGross',direction:'down',impact:-150});
  expect(result.signal?.days.map(day => [day.date,day.typical,day.history.length]))
    .toEqual([['2026-12-01',90,4],['2026-12-02',120,4],['2026-12-03',155,4]]);
});

it('shows substantial isolated changes and ignores ordinary moves or an incomplete baseline', () => {
  const mild = history();
  mild.at(-1)!.ppvGross -= 45;
  expect(evaluateModelAttention(account,mild,today).signal).toBeUndefined();
  const severe = history();
  severe.at(-1)!.ppvGross = 0;
  expect(evaluateModelAttention(account,severe,today).signal).toMatchObject({impact:-155,days:[{date:'2026-12-03'}]});
  expect(evaluateModelAttention(account,severe.slice(10),today)).toEqual({compared:false,signal:undefined});
});

it('does not interpret a newly active account with no matching sales history as a gain', () => {
  const dormant = history().map((day,index) => index < 28 ? {...day,gross:0,ppvGross:0} : day);
  expect(evaluateModelAttention(account,dormant,today)).toEqual({compared:false,signal:undefined});
});
