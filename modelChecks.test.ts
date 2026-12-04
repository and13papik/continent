import { afterEach, expect, it, vi } from 'vitest';
import { checkpointStatus, checkSnapshotRates, compareCheckSnapshots, canMoveModelCheck, type CheckSnapshot } from './modelChecks';
import { modelCheckCampaignRef, modelCheckCounters } from './api/_lib/model-check-campaigns';
import handler from './api/onlymonster/model-checks';

const mock = vi.hoisted(() => ({auth:vi.fn(),db:vi.fn()}));
vi.mock('./api/_lib/auth', () => ({
  requireSession:mock.auth,
  readBody:(req:any) => req.body,
  json:(res:any,status:number,payload:unknown) => res.status(status).json(payload),
}));
vi.mock('./api/_lib/supabase', () => ({getSupabaseClient:mock.db}));
const response = () => ({status:vi.fn().mockReturnThis(),json:vi.fn()});

afterEach(() => {vi.resetAllMocks();vi.unstubAllEnvs();});

it('keeps the journal Owner-only and rejects unauthenticated scheduled collection', async () => {
  const res = response();
  const req = {url:'/api/onlymonster/model-checks?account=5',method:'GET',headers:{}};
  mock.auth.mockResolvedValue(null);
  await handler(req,res);
  expect(mock.auth).toHaveBeenCalledWith(req,res,true);
  await handler({url:'/api/onlymonster/model-checks?action=collect',method:'GET',headers:{}},res);
  expect(res.status).toHaveBeenLastCalledWith(401);
  expect(mock.db).not.toHaveBeenCalled();
});

it('accepts a scheduled run only with its secret and skips when no check is due', async () => {
  vi.stubEnv('CRON_SECRET','synthetic-cron-test-secret');
  const filters = {
    select:vi.fn().mockReturnThis(),eq:vi.fn().mockReturnThis(),lte:vi.fn().mockReturnThis(),
    order:vi.fn().mockReturnThis(),limit:vi.fn().mockResolvedValue({data:[],error:null}),
  };
  mock.db.mockResolvedValue({from:vi.fn().mockReturnValue(filters)});
  const res = response();
  await handler({url:'/api/onlymonster/model-checks?action=collect',method:'GET',headers:{authorization:'Bearer synthetic-cron-test-secret'}},res);
  expect(mock.auth).not.toHaveBeenCalled();
  expect(filters.eq).toHaveBeenCalledWith('status','active');
  expect(res.json).toHaveBeenLastCalledWith({success:true,checked:0,saved:0});
});

it('tracks 24h and 72h independently and flags a missed checkpoint rather than using a late reading', () => {
  const origin = '2026-11-01T10:00:00.000Z';
  expect(checkpointStatus(origin,24,Date.parse('2026-11-02T09:59:00Z'))).toBe('waiting');
  expect(checkpointStatus(origin,24,Date.parse('2026-11-02T10:20:00Z'))).toBe('due');
  expect(checkpointStatus(origin,24,Date.parse('2026-11-02T12:01:00Z'))).toBe('missed');
  expect(checkpointStatus(origin,72,Date.parse('2026-11-04T10:05:00Z'))).toBe('due');
  expect(canMoveModelCheck('planned','completed')).toBe(false);
  expect(canMoveModelCheck('active','completed')).toBe(true);
});

it('uses the scheduled time when available, excludes future sends and keeps unknown opens blank', () => {
  const campaign = {
    id:'57',status:'unsent',created_at:'2026-11-01T10:00:00Z',scheduled_at:'2026-11-01T16:00:00Z',
    message:{price_gross:20},stats:{sent_messages_count:80,viewed_messages_count:26,purchased_messages_count:3,purchased_amount_gross:60},
  };
  expect(modelCheckCampaignRef(campaign,'mass',Date.parse('2026-11-01T15:00:00Z'))).toBeNull();
  expect(modelCheckCampaignRef(campaign,'mass',Date.parse('2026-11-02T08:00:00Z'))).toMatchObject({referenceAt:'2026-11-01T16:00:00.000Z',price:20});
  const stats = modelCheckCounters(campaign,'mass');
  expect(checkSnapshotRates(stats!)).toEqual({opens:32.5,buys:3.75,gross:75});
  expect(modelCheckCounters(campaign,'first')?.opened).toBeNull();
  expect(modelCheckCounters({...campaign,stats:{...campaign.stats,sent_messages_count:0}},'mass')).toBeNull();
});

it('compares samples normalized by sends and leaves deltas blank without matched checkpoints', () => {
  const control: CheckSnapshot = {check_id:'same',slot:'control',hours:24,sampled_at:'2026-12-03',sent:200,purchased:20,opened:null,gross:120};
  const test: CheckSnapshot = {...control,slot:'test',sent:100,purchased:14,gross:100};
  expect(compareCheckSnapshots(control,test)).toMatchObject({
    status:'available',purchaseDelta:-6,rateDelta:4,grossDelta:40,
  });
  expect(compareCheckSnapshots(control,{...test,sent:80})).toMatchObject({status:'small'});
  expect(compareCheckSnapshots({...control,purchased:1},{...test,purchased:1})).toMatchObject({status:'small'});
  expect(compareCheckSnapshots(control,{...test,hours:72})).toMatchObject({status:'incomplete',purchaseDelta:null,rateDelta:null,grossDelta:null});
  expect(compareCheckSnapshots(undefined,test)).toMatchObject({status:'incomplete',testRates:{gross:100},grossDelta:null});
});
