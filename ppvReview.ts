import { kyivWallTimeToUTC } from './api/_lib/shifts.js';

export type PurchaseStatus = 'unpaid' | 'paid' | 'unknown';
export type TrackerZone = 'kyiv' | 'utc';
export type ReviewChatMessage = {
  id: string;
  at: string;
  outgoing: boolean;
  text: string;
  attachments: number;
  price: number | null;
  purchase: PurchaseStatus;
};

const aliases = {
  sentAt: ['send date', 'sent at', 'sent date', 'sent time', 'date', 'created at', 'timestamp', 'дата отправки', 'время отправки', 'дата'],
  account: ['account', 'account name', 'accoynt', 'model', 'creator', 'profile', 'анкета', 'модель', 'аккаунт'],
  accountId: ['account id', 'om account id', 'onlymonster account id', 'id аккаунта', 'id анкеты'],
  sender: ['sender', 'sender name', 'operator', 'chatter', 'team member', 'отправитель', 'оператор', 'чаттер'],
  senderId: ['sender id', 'user id', 'operator id', 'chatter id', 'id оператора'],
  fan: ['fan', 'fan name', 'fan username', 'recipient', 'fan link', 'chat link', 'фан', 'фанат', 'получатель', 'ссылка на чат'],
  fanId: ['fan id', 'chat id', 'fan user id', 'recipient id', 'id фана', 'id чата'],
  price: ['price', 'price usd', 'message price', 'ppv price', 'цена', 'стоимость'],
  purchased: ['purchased', 'is purchased', 'is opened', 'unlocked', 'purchase status', 'bought', 'куплено', 'покупка', 'статус покупки', 'разблокировано'],
  id: ['message id', 'platform message id', 'msg id', 'id сообщения'],
  kind: ['sender type', 'message source', 'message type', 'source type', 'тип отправителя', 'тип сообщения'],
} as const;

export type TrackerColumn = keyof typeof aliases;
export type TrackerMapping = Partial<Record<TrackerColumn, number>>;
export type TrackerFile = { headers: string[]; rows: string[][]; mapping: TrackerMapping };
export type PpvAttempt = {
  key: string;
  sentAt: number;
  account: string;
  accountId?: string;
  sender: string;
  senderId?: string;
  fan: string;
  fanId?: string;
  messageId?: string;
  price: number;
  purchase: PurchaseStatus;
};

export const MAX_TRACKER_BYTES = 5 * 1024 * 1024;
const MAX_TRACKER_ROWS = 15000;
const normalize = (value: string) => value.trim().toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const automatedSender = /^(?:mass message|mass|pmm|am|automated|auto message|follow up|scheduled|mimic|api|bot|рассылка|авторассылка|авто сообщение|автосообщение)$/;
export const reviewName = (value: string) => value.trim().replace(/^@/, '').toLowerCase().replace(/\s+/g, ' ');
export const validOnlyMonsterId = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value);
export const validOnlyFansId = (value: unknown): value is string => validOnlyMonsterId(value) && Number.isSafeInteger(Number(value));

function parseRecords(source: string, separator: string, maxRows: number) {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (source[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (char === '"' && !cell) {
      quoted = true;
    } else if (char === separator) {
      row.push(cell.trim());
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      if (rows.length >= maxRows) return rows;
      row = [];
      cell = '';
    } else cell += char;
  }
  if (quoted) throw new Error('В таблице есть незакрытая кавычка. Скачайте выгрузку заново.');
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

export function readTrackerFile(raw: string): TrackerFile {
  const source = raw.replace(/^\uFEFF/, '').replace(/^sep=[,;\t]\r?\n/i, '');
  const separators = [',', ';', '\t'];
  const separator = separators.reduce((best, candidate) =>
    parseRecords(source, candidate, 1)[0]?.length > (parseRecords(source, best, 1)[0]?.length || 0) ? candidate : best);
  const [headers, ...rows] = parseRecords(source, separator, MAX_TRACKER_ROWS + 2);
  if (!headers || headers.length < 2 || !rows.length) throw new Error('Загрузите CSV или TSV из Message Tracker со строкой заголовков и сообщениями.');
  if (headers.length > 100 || rows.length > MAX_TRACKER_ROWS) throw new Error('Слишком большая выгрузка. Выберите более короткий период в Message Tracker.');
  const mapping: TrackerMapping = {};
  const names = headers.map(normalize);
  for (const field of Object.keys(aliases) as TrackerColumn[]) {
    const matches = names.map((value, i) => (aliases[field] as readonly string[]).includes(value) ? i : -1).filter(i => i >= 0);
    if (matches.length === 1) mapping[field] = matches[0];
  }
  return { headers, rows, mapping };
}

export function trackerDate(value: string, zone: TrackerZone): number {
  const match = /^(?:(\d{4})-(\d{2})-(\d{2})|(\d{1,2})\.(\d{1,2})\.(\d{4}))[T ,]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:\s*([AP]M))?(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/i.exec(value.trim());
  if (!match) return NaN;
  const [, isoYear, isoMonth, isoDay, localDay, localMonth, localYear, hours, minutes, seconds, fraction, meridiem, offset] = match;
  const hour = Number(hours), minute = Number(minutes), second = Number(seconds || '0');
  if (hour > 23 || minute > 59 || second > 59 || (meridiem && (hour < 1 || hour > 12))) return NaN;
  const hour24 = meridiem ? hour % 12 + (meridiem.toUpperCase() === 'PM' ? 12 : 0) : hour;
  const date = `${isoYear || localYear}-${(isoMonth || localMonth).padStart(2, '0')}-${(isoDay || localDay).padStart(2, '0')}`;
  const midnight = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== date) return NaN;
  const hh = String(hour24).padStart(2, '0');
  const ss = String(second).padStart(2, '0');
  const ms = (fraction || '').padEnd(3, '0');
  if (offset || zone === 'utc') return Date.parse(`${date}T${hh}:${minutes}:${ss}.${ms}${offset?.toUpperCase() || 'Z'}`);
  return Date.parse(kyivWallTimeToUTC(date, hour24)) + (minute * 60 + second) * 1000 + Number(ms);
}

export function trackerPurchase(value: string): PurchaseStatus {
  const key = normalize(value);
  if (['true', 'yes', '1', 'paid', 'purchased', 'opened', 'unlocked', 'да', 'куплено', 'оплачено', 'открыто', 'разблокировано'].includes(key) || /^[✓✔✅]\uFE0F?$/.test(value)) return 'paid';
  if (['false', 'no', '0', 'unpaid', 'not purchased', 'unpurchased', 'not bought', 'not opened', 'unopened', 'locked', 'нет', 'не куплено', 'не оплачено', 'не открыто', 'не разблокировано'].includes(key) || /^[✗✕❌]\uFE0F?$/.test(value)) return 'unpaid';
  return 'unknown';
}

function trackerPrice(value: string) {
  const simple = value.replace(/\s/g, '').replace(/^(?:USD|US\$|\$)|(?:USD|\$)$/gi, '').replace(',', '.');
  return /^\d{1,7}(?:\.\d{1,2})?$/.test(simple) ? Number(simple) : NaN;
}

function onlyFansId(value: string) {
  const id = /^(?:id\s*[:#]?\s*)?([1-9]\d*)$/i.exec(value)?.[1];
  if (validOnlyFansId(id)) return id;
  const linkedId = /^https:\/\/(?:www\.)?onlyfans\.com\/my\/chats\/chat\/([1-9]\d*)(?:[/?#]|$)/i.exec(value)?.[1];
  return validOnlyFansId(linkedId) ? linkedId : undefined;
}

export function trackerAttempts(file: TrackerFile, mapping: TrackerMapping, zone: TrackerZone) {
  if (!hasTrackerColumns(mapping)) return null;
  const attempts = new Map<string, PpvAttempt>();
  let invalid = 0;
  const dates = new Map<string, number>();
  for (const [index,row] of file.rows.entries()) {
    if (row.length > file.headers.length) { invalid++; continue; }
    const read = (field: TrackerColumn) => row[mapping[field] ?? -1] || '';
    const kind = normalize(read('kind'));
    if (automatedSender.test(kind) || automatedSender.test(normalize(read('sender')))) continue;
    const price = trackerPrice(read('price'));
    if (!(price > 0)) {
      if (read('price') && !Number.isFinite(price) && !['free','бесплатно',''].includes(normalize(read('price')))) invalid++;
      continue;
    }
    const timestamp = read('sentAt');
    let sentAt = dates.get(timestamp);
    if (sentAt == null) { sentAt = trackerDate(timestamp, zone); dates.set(timestamp, sentAt); }
    const account = read('account'), sender = read('sender');
    const rawFan = read('fan'), fanId = onlyFansId(read('fanId')) ?? onlyFansId(rawFan);
    const fan = (rawFan.startsWith('https://') ? '' : rawFan) || (fanId ? `#${fanId}` : '');
    if (!account || !sender || !fan || !Number.isFinite(sentAt)) { invalid++; continue; }
    const rawAccountId = read('accountId') || account, rawSenderId = read('senderId') || sender, rawMessageId = read('id');
    const accountId = validOnlyMonsterId(rawAccountId) ? rawAccountId : undefined;
    const senderId = validOnlyMonsterId(rawSenderId) ? rawSenderId : undefined;
    const messageId = validOnlyFansId(rawMessageId) ? rawMessageId : undefined;
    const key = messageId && fanId
      ? JSON.stringify([accountId || reviewName(account), fanId, messageId])
      : JSON.stringify([accountId || reviewName(account), fanId || reviewName(fan), senderId || reviewName(sender), sentAt, price,index]);
    const purchase = trackerPurchase(read('purchased'));
    const previous = attempts.get(key);
    if (previous?.purchase === 'paid' || (previous?.purchase === 'unpaid' && purchase === 'unknown')) continue;
    attempts.set(key, {key, sentAt, account, accountId, sender, senderId, fan, fanId, messageId, price, purchase});
  }
  return {attempts: [...attempts.values()].sort((a,b) => b.sentAt - a.sentAt), invalid};
}

export function hasTrackerColumns(mapping: TrackerMapping) {
  const needed: TrackerColumn[] = ['sentAt', 'account', 'sender', 'price', 'purchased'];
  return needed.every(field=>mapping[field]!=null) && (mapping.fan!=null || mapping.fanId!=null);
}
