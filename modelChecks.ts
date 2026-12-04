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

export function canMoveModelCheck(status: CheckStatus,target: CheckStatus) {
  return (status === 'planned' && (target === 'active' || target === 'stopped'))
    || (status === 'active' && (target === 'completed' || target === 'stopped'));
}
