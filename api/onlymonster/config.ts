import { requireSession, readBody } from '../_lib/auth.js';
import { getOmToken, setOmToken, getOmWebhookId, setOmWebhookId, isKvConfigured, isPlaceholderToken } from '../_lib/om-store.js';
import { getSupabaseCredentials } from '../_lib/supabase.js';
import { clearAuthFailure } from './analytics.js';
import { validateOmCampaignKey } from '../_lib/model-metrics.js';
import { campaignVaultUnavailable, readOmCampaignKey, saveOmCampaignKey } from '../_lib/om-campaign-key.js';

function sendJson(res: any, status: number, data: any) {
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    return res.status(status).json(data);
  }
  res.statusCode = status;
  if (typeof res.setHeader === 'function') {
    res.setHeader('Content-Type', 'application/json');
  }
  return res.end(JSON.stringify(data));
}

export default async function handler(req: any, res: any) {
  const method = req.method || 'GET';
  const campaignSettings = (req.query?.section ?? new URL(req.url || '/', 'http://localhost').searchParams.get('section')) === 'campaigns';
  if (!await requireSession(req, res, campaignSettings || method !== 'GET')) return;
  if (campaignSettings) return campaignKeySettings(req, res, method);
  const kvActive = isKvConfigured();

  if (method === 'GET') {
    const activeKey = await getOmToken();
    const isCustomKey = Boolean(activeKey && activeKey.length > 5 && !isPlaceholderToken(activeKey));
    const webhookId = await getOmWebhookId();
    const webhookSecret = process.env.WEBHOOK_SECRET || process.env.OM_WEBHOOK_SECRET || '';
    const supabaseCreds = await getSupabaseCredentials();

    return sendJson(res, 200, {
      success: true,
      apiKeyConfigured: isCustomKey,
      webhookId,
      webhookSecretConfigured: Boolean(webhookSecret && webhookSecret.trim().length > 0),
      supabaseConfigured: Boolean(supabaseCreds?.url && supabaseCreds?.key),
      supabaseUrl: supabaseCreds?.url || '',
      kvAvailable: kvActive
    });
  }

  if (method === 'POST') {
    let body = req.body || {};
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch (e) {
        body = {};
      }
    }
    const { token, apiKey, webhookId, webhookSecret } = body;
    const keyToUse = (token || apiKey || "").trim();
    if (keyToUse) {
      await setOmToken(keyToUse);
      clearAuthFailure();
    }
    if (webhookId) {
      await setOmWebhookId(webhookId);
    }
    if (webhookSecret) {
      process.env.WEBHOOK_SECRET = webhookSecret.trim();
      process.env.OM_WEBHOOK_SECRET = webhookSecret.trim();
    }
    // Database credentials are server environment configuration, never browser input.

    const currentKey = await getOmToken();
    const currentWebhookId = await getOmWebhookId();
    const activeSecret = process.env.WEBHOOK_SECRET || process.env.OM_WEBHOOK_SECRET || '';
    const supabaseCreds = await getSupabaseCredentials();

    return sendJson(res, 200, {
      success: true,
      message: kvActive 
        ? "Конфигурация успешно сохранена в Vercel KV" 
        : "Конфигурация обновлена в текущем инстансе",
      apiKeyConfigured: Boolean(currentKey && currentKey.length > 5 && !currentKey.startsWith("om_token_fc269e0")),
      webhookId: currentWebhookId,
      webhookSecretConfigured: Boolean(activeSecret && activeSecret.trim().length > 0),
      supabaseConfigured: Boolean(supabaseCreds?.url && supabaseCreds?.key),
      supabaseUrl: supabaseCreds?.url || '',
      kvAvailable: kvActive
    });
  }

  return sendJson(res, 405, { error: "Method not allowed" });
}

async function campaignKeySettings(req: any, res: any, method: string) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (method === 'GET') {
      const current = await readOmCampaignKey();
      return sendJson(res, 200, {success: true, configured: Boolean(current), editable: true});
    }
    if (method !== 'POST') return sendJson(res, 405, {success: false, error: 'Method not allowed'});
    const {token} = readBody(req);
    const key = typeof token === 'string' ? token.trim() : '';
    if (!/^[!-~]{20,512}$/.test(key) || isPlaceholderToken(key)) return sendJson(res, 400, {success: false, error: 'Вставь действующий API-ключ OnlyMonster.'});
    try { await validateOmCampaignKey(key); } catch (reason) {
      const message = reason instanceof Error && !['AbortError', 'TimeoutError', 'TypeError', 'SyntaxError'].includes(reason.name)
        ? reason.message : 'OnlyMonster временно не подтвердил доступ. Повтори проверку.';
      return sendJson(res, 422, {success: false, error: message});
    }
    await saveOmCampaignKey(key);
    return sendJson(res, 200, {success: true, configured: true, editable: true});
  } catch {
    return sendJson(res, 503, {success: false, error: campaignVaultUnavailable});
  }
}
