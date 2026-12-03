import { getSupabaseClient } from './supabase.js';

export const campaignVaultUnavailable = 'Хранилище ключа рассылок временно недоступно.';

export async function readOmCampaignKey(): Promise<string | null> {
  const db = await getSupabaseClient();
  if (!db) return null;
  const {data, error} = await db.rpc('continental_read_onlymonster_campaign_key').abortSignal(AbortSignal.timeout(6000));
  if (error) throw Error(campaignVaultUnavailable);
  return typeof data === 'string' && data ? data : null;
}

export async function saveOmCampaignKey(token: string): Promise<void> {
  const db = await getSupabaseClient();
  if (!db) throw Error(campaignVaultUnavailable);
  const {error} = await db.rpc('continental_save_onlymonster_campaign_key', {token_value: token}).abortSignal(AbortSignal.timeout(6000));
  if (error) throw Error(campaignVaultUnavailable);
}
