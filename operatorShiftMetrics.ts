import { aggregateAnalysis, metricNumber, rowModels, type Metrics, type RawMetric } from './shiftAnalysis.js';

export interface MetricIdentity { id: string; name: string; avatar: string; platform?: string; platformAccountId?: string; username?: string; label?: string }
export interface ShiftOperator {
  user_id: string; name: string; avatar: string; creator_ids: string[];
  messages_count: number | null; paid_messages_count: number | null; sold_messages_count: number | null;
  earnings: number | null; reply_time_avg: number | null; metrics: Metrics;
  replySamples?: number | null;
  byModel?: Record<string, OperatorHistoryValues>;
}
export interface OperatorHistoryValues {
  earnings: number | null;
  messages: number | null;
  ppvSent: number | null;
  ppvSold: number | null;
  ppvGross: number | null;
  tips: number | null;
  replySeconds: number | null;
  replySamples: number | null;
}
export interface OperatorShiftReport {
  success: true; date: string; shiftIndex: number; generatedAt: string;
  range: { start: string; end: string; label: string }; complete: boolean;
  partial: boolean; warnings: string[]; operators: ShiftOperator[]; accounts: MetricIdentity[];
}

/** Shared arithmetic only. No AI, event feed, webhook or database calls. */
export function aggregateShiftOperators(rows: RawMetric[], members: MetricIdentity[]): ShiftOperator[] {
  const grouped = new Map<string, RawMetric[]>(), identities = new Map(members.map(member => [member.id, member]));
  for (const row of rows) {
    const rawId = row.user_id ?? row.member_id ?? row.id;
    if (typeof rawId !== 'number' && typeof rawId !== 'string') continue;
    const id = String(rawId); if (!id) continue;
    grouped.set(id, [...(grouped.get(id) || []), row]);
  }
  return [...grouped].map(([id, items]) => {
    const metrics = aggregateAnalysis(items), member = identities.get(id), first = items[0];
    // Providers commonly send zero as a placeholder when no response was measured.
    // Zero-observation rows carry no weight; do not turn an unknown time into a fast response.
    const replies = items.filter(row => metricNumber(row.reply_time_count) !== 0).map<RawMetric>(row => {
      const average = metricNumber(row.reply_time_avg ?? row.reply_time);
      const measured = average === 0 && metricNumber(row.reply_time_count) === null ? null : average;
      return { ...row, reply_time_avg: measured, reply_time: measured };
    });
    metrics.replySeconds = aggregateAnalysis(replies).replySeconds;
    return { user_id: id, name: member?.name || String(first.user_name || first.name || `Оператор #${id}`), avatar: member?.avatar || '',
      creator_ids: [...new Set(items.flatMap(rowModels))], messages_count: metrics.messages_count,
      paid_messages_count: metrics.paid_messages_count, sold_messages_count: metrics.sold_messages_count,
      earnings: metrics.net, reply_time_avg: metrics.replySeconds, metrics,
      replySamples: replies.length && replies.every(row => metricNumber(row.reply_time_count) !== null)
        ? replies.reduce((total, row) => total + metricNumber(row.reply_time_count)!, 0) : null };
  });
}

export function operatorHistoryValues(operator: ShiftOperator): OperatorHistoryValues {
  return {
    earnings: operator.earnings, messages: operator.messages_count, ppvSent: operator.paid_messages_count,
    ppvSold: operator.sold_messages_count, ppvGross: operator.metrics.sold_messages_price_sum,
    tips: operator.metrics.tips_amount_sum, replySeconds: operator.reply_time_avg, replySamples: operator.replySamples ?? null,
  };
}

export function attachModelMetrics(operators: ShiftOperator[], rows: RawMetric[]): void {
  const byOperator = new Map<string, RawMetric[]>();
  for (const row of rows) {
    const id = String(row.user_id ?? row.member_id ?? row.id ?? '');
    const items = byOperator.get(id) ?? [];
    items.push(row);
    byOperator.set(id, items);
  }
  for (const operator of operators) {
    const items = byOperator.get(operator.user_id) ?? [];
    // An aggregate covering multiple or unknown models cannot be attributed safely.
    if (!items.length || items.some(row => rowModels(row).length !== 1)) continue;
    const entries = operator.creator_ids.flatMap(id => {
      const [model] = aggregateShiftOperators(items.filter(row => rowModels(row)[0] === id), []);
      return model ? [[id, operatorHistoryValues(model)] as const] : [];
    });
    operator.byModel = Object.fromEntries(entries);
  }
}

export function operatorIsInactive(op: { messages_count: number | null; paid_messages_count: number | null; sold_messages_count: number | null; earnings?: number | null }): boolean {
  return [op.messages_count, op.paid_messages_count, op.sold_messages_count, op.earnings].every(value => value === 0);
}

export function shiftMetricTotal(operators: ShiftOperator[], key: 'messages_count' | 'paid_messages_count' | 'sold_messages_count' | 'earnings'): number | null {
  return operators.every(op => op[key] !== null) ? Math.round(operators.reduce((sum, op) => sum + op[key]!, 0) * 100) / 100 : null;
}
