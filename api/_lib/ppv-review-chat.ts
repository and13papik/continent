import { setTimeout as delay } from 'node:timers/promises';
import { validOnlyFansId, validOnlyMonsterId, type ReviewChatMessage } from '../../ppvReview.js';
import { json, readBody } from './auth.js';
import { getOmToken, isPlaceholderToken } from './om-store.js';

const providerBase = 'https://omapi.onlymonster.ai/api/v0';

class ChatError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function providerJson(path: string, token: string, scope: string) {
  const response = await fetch(`${providerBase}/${path}`, {
    headers: {'x-om-auth-token': token, Accept:'application/json'},
    signal: AbortSignal.timeout(8000), redirect:'error', cache:'no-store',
  });
  if (response.ok) return response.json();
  await response.body?.cancel();
  if (response.status === 401) throw new ChatError(503, 'Ключ OnlyMonster недействителен. Проверьте подключение в настройках.');
  if (response.status === 403) throw new ChatError(403, `OnlyMonster отклонил доступ. Проверьте право ${scope} и доступ ключа к этой анкете.`);
  if (response.status === 404) throw new ChatError(404, 'OnlyMonster не нашёл анкету или диалог. Проверьте выбранную анкету и ID фана.');
  if (response.status === 422) throw new ChatError(422, 'OnlyMonster не смог открыть диалог. Проверьте, что анкета подключена.');
  if (response.status === 429) throw new ChatError(429, 'OnlyMonster ограничил частоту просмотра. Повторите через несколько секунд.');
  throw new ChatError(502, 'OnlyMonster сейчас не возвращает диалог.');
}

function plainMessage(value: unknown) {
  if (typeof value !== 'string') return '';
  const entities: Record<string, string> = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
  return value.slice(0, 10000).replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^<>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, key) => key === '#39' ? "'" : entities[key]).trim();
}

function extractMessages(body: unknown): ReviewChatMessage[] {
  const items = (body as {items?: unknown})?.items;
  if (!Array.isArray(items)) throw new ChatError(502, 'OnlyMonster вернул неизвестный формат диалога.');
  const messages: ReviewChatMessage[] = [];
  for (const row of items.slice(0, 50)) {
    const id = typeof row?.id === 'number' && Number.isSafeInteger(row.id) ? String(row.id) : row?.id;
    if (!validOnlyFansId(id) || typeof row.is_sent_by_me !== 'boolean' || typeof row.created_at !== 'string' || !Number.isFinite(Date.parse(row.created_at))) continue;
    const price = typeof row.price === 'number' && Number.isFinite(row.price) && row.price > 0 ? row.price : null;
    messages.push({
      id, at: row.created_at, outgoing: row.is_sent_by_me, text: plainMessage(row.text),
      attachments: Number.isSafeInteger(row.media_count) && row.media_count > 0 ? row.media_count : 0,
      price, purchase: !price || typeof row.is_opened !== 'boolean' ? 'unknown' : row.is_opened ? 'paid' : 'unpaid',
    });
  }
  return messages;
}

export async function ppvReviewChat(req: any, res: any) {
  // OnlyMonster marks the OnlyFans chat as read. Page loads and prefetches must not call this.
  if (req.method !== 'POST') return json(res, 405, {success:false, error:'Method not allowed'});
  const {accountId, fanId, messageId} = readBody(req);
  if (!validOnlyMonsterId(accountId) || !validOnlyFansId(fanId) || (messageId != null && !validOnlyFansId(messageId))) {
    return json(res, 400, {success:false,error:'Нужны корректные ID анкеты и диалога.'});
  }
  try {
    const token = process.env.ONLYMONSTER_CHAT_API_TOKEN?.trim() || await getOmToken();
    if (isPlaceholderToken(token)) throw new ChatError(503, 'OnlyMonster не подключён. Проверьте ключ в настройках.');
    const {account} = await providerJson(`accounts/${accountId}`, token, 'accounts.view');
    if (String(account?.id) !== accountId || account?.platform !== 'onlyfans') {
      throw new ChatError(422, 'Для просмотра выберите анкету OnlyFans.');
    }

    const path = `accounts/${accountId}/chats/${fanId}/messages`;
    const read = async (order: 'asc' | 'desc') => {
      const query = new URLSearchParams({order, limit: messageId ? '15' : '50'});
      if (messageId) query.set('message_id',messageId);
      return extractMessages(await providerJson(`${path}?${query}`,token,'onlyfans.messages'));
    };
    const before = await read('desc');
    let after: ReviewChatMessage[] = [], partial = false;
    if (messageId) {
      // OnlyFans chat reads share an account limit of one request per second.
      await delay(1100);
      try { after = await read('asc'); } catch { partial = true; }
    }
    const unique = new Map([...before, ...after].map(message => [message.id,message]));
    const messages = [...unique.values()].sort((a,b) => Date.parse(a.at)-Date.parse(b.at) || Number(a.id)-Number(b.id));
    return json(res, 200, {success:true,messages,partial});
  } catch (error) {
    return json(res, error instanceof ChatError ? error.status : 502, {
      success:false,error: error instanceof ChatError ? error.message : 'Не удалось получить диалог. Попробуйте ещё раз.',
    });
  }
}
