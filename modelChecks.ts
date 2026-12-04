export const checkpointHours = [24,72] as const;
export const campaignSlots = ['control','test'] as const;
export type CheckpointHours = typeof checkpointHours[number];
export type CampaignSlot = typeof campaignSlots[number];
export type CheckCampaignKind = 'mass' | 'first';
export type CheckStatus = 'planned' | 'active' | 'completed' | 'stopped';
export type CheckOutcome = 'promising' | 'no_improvement' | 'inconclusive';

export type CheckCampaignRef = {id:string; kind:CheckCampaignKind; referenceAt:string; createdAt:string; price:number | null};
export type ModelCheck = {
  id:string; account_id:string; title:string; plan:string; status:CheckStatus; revision:number;
  outcome:CheckOutcome | null; result:string | null; source_id:string | null;
  campaigns:Record<CampaignSlot,CheckCampaignRef> | null; created_at:string;
};
export type CheckSnapshot = {
  check_id:string; slot:CampaignSlot; hours:CheckpointHours; sampled_at:string;
  sent:number; opened:number | null; purchased:number; gross:number;
};

const hour = 3600000;
const tolerance = 2*hour;

export function checkpointTime(reference: string, hours: CheckpointHours) {
  return Date.parse(reference) + hours*hour;
}

export function checkpointStatus(reference: string, hours: CheckpointHours, at: number) {
  const due = checkpointTime(reference,hours);
  if (at < due) return 'waiting';
  return at <= due+tolerance ? 'due' : 'missed';
}

export function checkSnapshotRates(snapshot: Pick<CheckSnapshot,'sent'|'opened'|'purchased'|'gross'>) {
  return {
    opens:snapshot.sent && snapshot.opened !== null ? snapshot.opened*100/snapshot.sent : null,
    buys:snapshot.sent ? snapshot.purchased*100/snapshot.sent : null,
    gross:snapshot.sent ? snapshot.gross*100/snapshot.sent : null,
  };
}

// A sample-size prompt for the journal, rather than a statistical significance test.
export const checkComparisonMinimum = {sentPerVariant:100, purchasesTogether:10};

export function compareCheckSnapshots(control?: CheckSnapshot,test?: CheckSnapshot) {
  const controlRates = control ? checkSnapshotRates(control) : null;
  const testRates = test ? checkSnapshotRates(test) : null;
  const difference = (baseline: number | null | undefined, current: number | null | undefined) =>
    baseline == null || current == null ? null : current-baseline;
  const both = Boolean(control && test && control.hours === test.hours);
  return {
    controlRates,testRates,
    status: !both || !control || !test ? 'incomplete' as const
      : Math.min(control.sent,test.sent) < checkComparisonMinimum.sentPerVariant
        || control.purchased+test.purchased < checkComparisonMinimum.purchasesTogether ? 'small' as const : 'available' as const,
    purchaseDelta: both ? difference(control?.purchased,test?.purchased) : null,
    rateDelta: both ? difference(controlRates?.buys,testRates?.buys) : null,
    grossDelta: both ? difference(controlRates?.gross,testRates?.gross) : null,
  };
}

export function canMoveModelCheck(status: CheckStatus,target: CheckStatus) {
  return (status === 'planned' && (target === 'active' || target === 'stopped'))
    || (status === 'active' && (target === 'completed' || target === 'stopped'));
}
