import { beforeEach, expect, it, vi } from 'vitest';
import handler from './api/onlymonster/config';

const mock = vi.hoisted(() => ({session:vi.fn(), read:vi.fn(), validate:vi.fn(), save:vi.fn()}));
vi.mock('./api/_lib/auth', () => ({requireSession:mock.session, readBody:(req: any) => req.body || {}}));
vi.mock('./api/_lib/om-campaign-key', () => ({readOmCampaignKey:mock.read, saveOmCampaignKey:mock.save, campaignVaultUnavailable:'Vault unavailable'}));
vi.mock('./api/_lib/model-metrics', () => ({validateOmCampaignKey:mock.validate}));

const response = () => ({setHeader:vi.fn(), status:vi.fn().mockReturnThis(), json:vi.fn()});
const url = '/api/onlymonster/config?section=campaigns';
const token = 'synthetic-onlymonster-campaign-credential';

beforeEach(() => {
  vi.resetAllMocks();
  mock.session.mockResolvedValue({role:'owner'});
});

it('requires Owner access before reading or writing a campaign key', async () => {
  mock.session.mockResolvedValue(null);
  const res = response();
  for (const method of ['GET','POST']) {
    const req = {method, url, body:{token}};
    await handler(req, res);
    expect(mock.session).toHaveBeenLastCalledWith(req, res, true);
  }
  expect(mock.read).not.toHaveBeenCalled();
  expect(mock.validate).not.toHaveBeenCalled();
  expect(mock.save).not.toHaveBeenCalled();
});

it('returns only connection status and prevents response caching', async () => {
  mock.read.mockResolvedValue(token);
  const res = response();
  await handler({method:'GET', url}, res);
  expect(res.setHeader).toHaveBeenCalledWith('Cache-Control','no-store');
  expect(res.json).toHaveBeenLastCalledWith({success:true, configured:true, editable:true});
});

it('preserves the stored key when the replacement fails validation and saves only a verified key', async () => {
  const res = response();
  await handler({method:'POST', url, body:{token:'invalid'}}, res);
  expect(res.status).toHaveBeenLastCalledWith(400);
  expect(mock.validate).not.toHaveBeenCalled();
  mock.validate.mockRejectedValueOnce(Error('Проверь право mass_messages.view.'));
  await handler({method:'POST', url, body:{token}}, res);
  expect(res.status).toHaveBeenLastCalledWith(422);
  expect(mock.save).not.toHaveBeenCalled();
  await handler({method:'POST', url, body:{token:` ${token} `}}, res);
  expect(mock.validate).toHaveBeenLastCalledWith(token);
  expect(mock.save).toHaveBeenCalledWith(token);
  expect(mock.validate.mock.invocationCallOrder.at(-1)).toBeLessThan(mock.save.mock.invocationCallOrder[0]);
  expect(res.json).toHaveBeenLastCalledWith({success:true, configured:true, editable:true});
});
