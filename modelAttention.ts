import { offsetShiftDate } from './operatorHistory.js';
import type { DailyModelSales, ModelAccount, ModelPeriod } from './modelMetrics.js';

export type AttentionMetric = 'gross' | 'ppvGross';
export type AttentionDay = {
  date:string; actual:number; typical:number;
  history:{date:string;value:number}[];
};
export type ModelAttentionSignal = {
  account:ModelAccount; metric:AttentionMetric; direction:'up' | 'down'; impact:number; days:AttentionDay[];
};
export type ModelAttentionReport = {
  success:true; checked:number; compared:number; total:number;
  period:ModelPeriod; generatedAt:string; signals:ModelAttentionSignal[];
};

const metrics = ['gross','ppvGross'] as const;
export const attentionMetricLabels = {gross:'Выручка по покупкам',ppvGross:'Выручка от PPV'};
export const attentionHistoryWeeks = 4;
export const attentionRecentDays = 3;
const money = (value: number) => Math.round(value*100)/100;

function median(values: number[]) {
  const sorted = [...values].sort((a,b) => a-b);
  const middle = Math.floor(sorted.length/2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2;
}

export function evaluateModelAttention(account: ModelAccount, series: DailyModelSales[], today: string) {
  const days = new Map(series.map(day => [day.date,day]));
  let compared = false;
  const candidates: ModelAttentionSignal[] = [];
  for (const metric of metrics) {
    let direction: ModelAttentionSignal['direction'] = 'down';
    const observations: AttentionDay[] = [];
    for (let offset=1; offset<=attentionRecentDays; offset++) {
      const date = offsetShiftDate(today,-offset);
      const actual = days.get(date)?.[metric];
      const history = Array.from({length:attentionHistoryWeeks},(_,week) => {
        const reference = offsetShiftDate(date,-7*(week+1));
        return {date:reference,value:days.get(reference)?.[metric]};
      }).filter((item): item is {date:string;value:number} => item.value != null && Number.isFinite(item.value));
      if (actual == null || !Number.isFinite(actual) || history.length !== attentionHistoryWeeks
        || history.filter(item => item.value > 0).length < 3) break;
      compared = true;
      const typical = money(median(history.map(item => item.value)));
      const deviation = median(history.map(item => Math.abs(item.value-typical)));
      const change = money(actual-typical);
      const side = change < 0 ? 'down' : 'up';
      if (Math.abs(change) < Math.max(15,typical*.25,2*deviation) || (observations.length && side !== direction)) break;
      direction = side;
      observations.push({date,actual,typical,history});
    }
    if (!observations.length) continue;
    const first = observations[0];
    if (observations.length === 1 && Math.abs(first.actual-first.typical) < Math.max(75,first.typical*.45)) continue;
    const impact = money(observations.reduce((sum,day) => sum+day.actual-day.typical,0));
    candidates.push({account,metric,direction,impact,days:observations.reverse()});
  }
  candidates.sort((a,b) => Math.abs(b.impact)-Math.abs(a.impact));
  return {compared,signal:candidates[0]};
}
