import { sqlConversationInCompany } from './contact-scope.js';
import { unhideConversation } from './conversation-visibility.js';
import { many, one, run } from './db.js';
import { looksLikeHumanHandoff } from './human-handoff.js';
import { looksLikePhoneName, phonesMatch } from './phone.js';

const now = () => new Date().toISOString();

function preferNamed(current: string, incoming: string): string {
  if (!looksLikePhoneName(current) && looksLikePhoneName(incoming)) return current;
  if (!incoming.trim()) return current;
  return incoming;
}

function sameText(current: string | null | undefined, next: string): boolean {
  return String(current || '') === String(next || '');
}

export type ContactRecord = {
  id: string;
  name: string;
  phone: string;
  email: string;
  notes: string;
  prompt: string;
  instructions: string;
  bot_enabled: number;
  human_handoff: number;
  awaiting_human: number;
  human_unread: number;
  audio_accessibility: number;
  blocked: number;
  hidden: number;
  tags_json: string;
  roteiro_id: string;
  company_odoo_id: string;
  company_name: string;
  message_count: number;
  updated_at: string;
};

export type ConversationRecord = {
  id: string;
  contact_id: string;
  contact_name: string;
  contact_phone: string;
  status: string;
  preview: string;
  last_message_at: string;
  channel_id: string;
  human_handoff: number;
  awaiting_human: number;
  human_unread: number;
  updated_at: string;
};

export type MessageRecord = {
  id: string;
  conversation_id: string;
  direction: string;
  type: string;
  text: string;
  media_url: string;
  created_at: string;
  origin: string;
  delivery_status: string;
  delivery_code: string;
};

export async function upsertContact(input: {
  id: string;
  name: string;
  phone: string;
  email: string;
  tags: string[];
  blocked: boolean;
  raw: unknown;
}): Promise<void> {
  const existing = await one<{
    name: string;
    phone: string;
    email: string;
    tags_json: string;
    blocked: number;
    hidden: number;
  }>('SELECT name, phone, email, tags_json, blocked, hidden FROM contacts WHERE id = $1', [input.id]);
  if (Number(existing?.hidden) === 1) return;
  if (!existing && (await hiddenByPhone(input.phone))) return;
  const name = existing ? preferNamed(existing.name, input.name) : input.name;
  const phone = existing && input.phone === '' ? existing.phone : input.phone;
  const email = existing && input.email === '' ? existing.email : input.email;
  const tags = JSON.stringify(input.tags);
  const blocked = input.blocked ? 1 : 0;
  if (
    existing &&
    existing.name === name &&
    existing.phone === phone &&
    existing.email === email &&
    existing.tags_json === tags &&
    Number(existing.blocked) === blocked
  ) {
    return;
  }
  await run(
    `INSERT INTO contacts(id, name, phone, email, tags_json, blocked, raw_json, updated_at)
     VALUES($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       phone = excluded.phone,
       email = excluded.email,
       tags_json = excluded.tags_json,
       blocked = excluded.blocked,
       raw_json = excluded.raw_json,
       updated_at = excluded.updated_at`,
    [input.id, name, phone, email, tags, blocked, JSON.stringify(input.raw), now()],
  );
}

const contactCompanySql = `COALESCE(contacts.company_odoo_id, '') AS company_odoo_id,
            COALESCE((SELECT name FROM forms_companies WHERE id = contacts.company_odoo_id), '') AS company_name`;

export async function listContacts(search = '', companyId: string | null = null): Promise<ContactRecord[]> {
  const like = `%${search.trim()}%`;
  const params: unknown[] = [like];
  let scope = '';
  if (companyId !== null) {
    params.push(companyId);
    scope = ` AND $${params.length} <> '' AND contacts.company_odoo_id = $${params.length}`;
  }
  return many<ContactRecord>(
    `SELECT id, name, phone, email, notes, prompt, instructions, bot_enabled, human_handoff, audio_accessibility,
            blocked, hidden, tags_json, roteiro_id,
            ${contactCompanySql},
            updated_at,
            (SELECT COUNT(*)::int
             FROM messages msg
             JOIN conversations conv ON conv.id = msg.conversation_id
             WHERE conv.hidden = 0
               AND (
                 conv.contact_id = contacts.id
                 OR (
                   regexp_replace(contacts.phone, '[^0-9]', '', 'g') <> ''
                   AND right(regexp_replace(conv.contact_phone, '[^0-9]', '', 'g'), 11)
                       = right(regexp_replace(contacts.phone, '[^0-9]', '', 'g'), 11)
                 )
               )) AS message_count
     FROM contacts
     WHERE hidden = 0 AND (name ILIKE $1 OR phone ILIKE $1 OR notes ILIKE $1)${scope}
     ORDER BY updated_at DESC`,
    params,
  );
}

export async function getContact(id: string): Promise<ContactRecord | undefined> {
  return one<ContactRecord>(
    `SELECT id, name, phone, email, notes, prompt, instructions, bot_enabled, human_handoff, audio_accessibility,
            blocked, hidden, tags_json, roteiro_id,
            ${contactCompanySql},
            updated_at, 0 AS message_count
     FROM contacts WHERE id = $1`,
    [id],
  );
}

export async function setHumanHandoff(contactId: string, active: boolean): Promise<void> {
  if (active) {
    // Toggle manual: assume o operador; não mantém alerta de handoff/unread.
    await run(
      'UPDATE contacts SET human_handoff = 1, awaiting_human = 0, human_unread = 0 WHERE id = $1',
      [contactId],
    );
    return;
  }
  await run(
    'UPDATE contacts SET human_handoff = 0, awaiting_human = 0, human_unread = 0 WHERE id = $1',
    [contactId],
  );
}

/** Alerta na Inbox: IA pediu humano e ninguém respondeu ainda. */
export async function setAwaitingHuman(contactId: string, active: boolean): Promise<void> {
  if (active) {
    await run('UPDATE contacts SET awaiting_human = 1, human_handoff = 1 WHERE id = $1', [contactId]);
    return;
  }
  await run('UPDATE contacts SET awaiting_human = 0 WHERE id = $1', [contactId]);
}

/** Nova mensagem inbound enquanto a conversa está em modo Humano. */
export async function setHumanUnread(contactId: string, active: boolean): Promise<void> {
  await run('UPDATE contacts SET human_unread = $1 WHERE id = $2', [active ? 1 : 0, contactId]);
}

export async function hideContact(id: string, phone: string): Promise<void> {
  const digits = phone.replace(/\D/g, '');
  const tail = digits.length >= 10 ? digits.slice(-11) : '';
  await run('UPDATE contacts SET hidden = 1, updated_at = $2 WHERE id = $1', [id, now()]);
  await run('UPDATE contact_messages SET active = 0 WHERE contact_id = $1', [id]);
  await run(
    `UPDATE conversations SET hidden = 1
     WHERE contact_id = $1
        OR ($2 <> '' AND right(regexp_replace(contact_phone, '[^0-9]', '', 'g'), 11) = $2)`,
    [id, tail],
  );
}

async function hiddenByPhone(phone: string): Promise<boolean> {
  const row = await one<{ id: string }>(
    `SELECT id FROM contacts
     WHERE hidden = 1
       AND regexp_replace($1, '[^0-9]', '', 'g') <> ''
       AND right(regexp_replace(phone, '[^0-9]', '', 'g'), 11)
           = right(regexp_replace($1, '[^0-9]', '', 'g'), 11)
     LIMIT 1`,
    [phone],
  );
  return Boolean(row);
}

export async function insertContactIfMissing(input: {
  id: string;
  name: string;
  phone: string;
}): Promise<void> {
  if (await hiddenByPhone(input.phone)) return;
  await run(
    `INSERT INTO contacts(id, name, phone, email, tags_json, blocked, raw_json, updated_at)
     VALUES($1, $2, $3, '', '[]', 0, '{}', $4)
     ON CONFLICT(id) DO NOTHING`,
    [input.id, input.name, input.phone, now()],
  );
}

export async function upsertConversation(input: {
  id: string;
  contactId: string;
  contactName: string;
  contactPhone: string;
  status: string;
  preview: string;
  lastMessageAt: string;
  channelId: string;
  raw: unknown;
}): Promise<boolean> {
  const existing = await one<{
    contact_id: string;
    contact_name: string;
    contact_phone: string;
    status: string;
    preview: string;
    last_message_at: string;
    channel_id: string;
  }>(
    `SELECT contact_id, contact_name, contact_phone, status, preview, last_message_at, channel_id
     FROM conversations WHERE id = $1`,
    [input.id],
  );
  const contactName = existing ? preferNamed(existing.contact_name, input.contactName) : input.contactName;
  if (
    existing &&
    sameText(existing.contact_id, input.contactId) &&
    existing.contact_name === contactName &&
    sameText(existing.contact_phone, input.contactPhone) &&
    sameText(existing.status, input.status) &&
    sameText(existing.preview, input.preview) &&
    sameText(existing.last_message_at, input.lastMessageAt) &&
    sameText(existing.channel_id, input.channelId)
  ) {
    return false;
  }
  await run(
    `INSERT INTO conversations(
       id, contact_id, contact_name, contact_phone, status, preview, last_message_at, channel_id, raw_json, updated_at
     ) VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT(id) DO UPDATE SET
       contact_id = excluded.contact_id,
       contact_name = excluded.contact_name,
       contact_phone = excluded.contact_phone,
       status = excluded.status,
       preview = excluded.preview,
       last_message_at = excluded.last_message_at,
       channel_id = excluded.channel_id,
       raw_json = excluded.raw_json,
       updated_at = excluded.updated_at`,
    [
      input.id,
      input.contactId,
      contactName,
      input.contactPhone,
      input.status,
      input.preview,
      input.lastMessageAt,
      input.channelId,
      JSON.stringify(input.raw),
      now(),
    ],
  );
  return true;
}

const personKey = `COALESCE(NULLIF(conversations.contact_id, ''), NULLIF(conversations.contact_phone, ''), conversations.id)`;

export async function listConversations(companyId: string | null = null): Promise<ConversationRecord[]> {
  const params: unknown[] = [];
  let scope = '';
  if (companyId !== null) {
    params.push(companyId);
    scope = ` AND ${sqlConversationInCompany('conversations', '$1')}`;
  }
  const rows = await many<ConversationRecord>(
    `SELECT id, contact_id, contact_name, contact_phone, status, preview, last_message_at, channel_id,
            updated_at, human_handoff, awaiting_human, human_unread
     FROM (
       SELECT DISTINCT ON (${personKey})
              conversations.id, conversations.contact_id, conversations.contact_name, conversations.contact_phone,
              conversations.status, conversations.preview, conversations.last_message_at, conversations.channel_id,
              conversations.updated_at,
              COALESCE(contacts.human_handoff, 0) AS human_handoff,
              COALESCE(contacts.awaiting_human, 0) AS awaiting_human,
              COALESCE(contacts.human_unread, 0) AS human_unread
       FROM conversations
       LEFT JOIN contacts ON contacts.id = conversations.contact_id
       WHERE conversations.hidden = 0${scope}
       ORDER BY ${personKey}, conversations.last_message_at DESC
     ) people
     ORDER BY last_message_at DESC`,
    params,
  );
  const named = await attachContactNames(rows);
  return syncHandoffFromPreviews(named);
}

export async function getConversation(id: string): Promise<ConversationRecord | undefined> {
  const row = await one<ConversationRecord>(
    `SELECT conversations.id, conversations.contact_id, conversations.contact_name, conversations.contact_phone,
            conversations.status, conversations.preview, conversations.last_message_at, conversations.channel_id,
            conversations.updated_at,
            COALESCE(contacts.human_handoff, 0) AS human_handoff,
            COALESCE(contacts.awaiting_human, 0) AS awaiting_human,
            COALESCE(contacts.human_unread, 0) AS human_unread
     FROM conversations
     LEFT JOIN contacts ON contacts.id = conversations.contact_id
     WHERE conversations.id = $1`,
    [id],
  );
  if (!row) return undefined;
  return (await attachContactNames([row]))[0];
}

async function attachContactNames(rows: ConversationRecord[]): Promise<ConversationRecord[]> {
  if (!rows.length) return rows;
  const contacts = await many<{
    id: string;
    name: string;
    phone: string;
    human_handoff: number;
    awaiting_human: number;
    human_unread: number;
  }>('SELECT id, name, phone, human_handoff, awaiting_human, human_unread FROM contacts WHERE hidden = 0');
  return rows.map((row) => {
    const byId = contacts.find((item) => item.id === row.contact_id);
    const byPhone = contacts.find((item) => phonesMatch(item.phone, row.contact_phone));
    const named = [byId, byPhone].find((item) => item && !looksLikePhoneName(item.name));
    return {
      ...row,
      contact_name: named?.name || (!looksLikePhoneName(row.contact_name) ? row.contact_name : byId?.name || byPhone?.name || row.contact_name || row.contact_phone),
      human_handoff: byId?.human_handoff ?? byPhone?.human_handoff ?? row.human_handoff,
      awaiting_human: byId?.awaiting_human ?? byPhone?.awaiting_human ?? row.awaiting_human ?? 0,
      human_unread: byId?.human_unread ?? byPhone?.human_unread ?? row.human_unread ?? 0,
    };
  });
}

/** Recupera handoffs já enviados pela IA quando o alerta ainda não estava ligado. */
async function syncHandoffFromPreviews(
  rows: ConversationRecord[],
): Promise<ConversationRecord[]> {
  const pending = rows.filter(
    (row) =>
      Number(row.awaiting_human) !== 1 &&
      row.contact_id &&
      looksLikeHumanHandoff(row.preview || ''),
  );
  if (!pending.length) return rows;
  await Promise.all(pending.map((row) => setAwaitingHuman(row.contact_id, true)));
  const activated = new Set(pending.map((row) => row.contact_id));
  return rows.map((row) =>
    activated.has(row.contact_id) ? { ...row, human_handoff: 1, awaiting_human: 1 } : row,
  );
}

export async function upsertMessage(input: {
  id: string;
  conversationId: string;
  direction: string;
  type: string;
  text: string;
  mediaUrl?: string;
  createdAt: string;
  origin?: string;
  raw: unknown;
}): Promise<boolean> {
  const inserted = await one<{ id: string }>(
    `INSERT INTO messages(id, conversation_id, direction, type, text, media_url, created_at, raw_json, origin)
     VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT(id) DO NOTHING
     RETURNING id`,
    [
      input.id,
      input.conversationId,
      input.direction,
      input.type,
      input.text,
      input.mediaUrl || '',
      input.createdAt,
      JSON.stringify(input.raw),
      input.origin || 'contact',
    ],
  );
  if (inserted) {
    await unhideConversation(input.conversationId);
    return true;
  }
  await run(
    `UPDATE messages SET
       text = $2,
       direction = $3,
       type = $4,
       media_url = $5,
       raw_json = $6,
       origin = CASE
         WHEN origin IN ('manual', 'agent', 'scheduled') THEN origin
         ELSE $7
       END
     WHERE id = $1`,
    [
      input.id,
      input.text,
      input.direction,
      input.type,
      input.mediaUrl || '',
      JSON.stringify(input.raw),
      input.origin || 'contact',
    ],
  );
  return false;
}

/** A URL assinada da Névoa fica no JSON da mensagem; a coluna media_url só passou a ser preenchida depois. */
const mediaUrlSql = `COALESCE(
  NULLIF(media_url, ''),
  raw_json::jsonb #>> '{body,media,url}',
  raw_json::jsonb #>> '{media,url}',
  ''
)`;

const deliveryColumns = `
  COALESCE(raw_json::jsonb #>> '{delivery,status}', raw_json::jsonb ->> 'status', '') AS delivery_status,
  COALESCE(raw_json::jsonb #>> '{delivery,errors,0,code}', '') AS delivery_code`;

const samePerson = `
  SELECT id FROM conversations
  WHERE id = $1
     OR (contact_id <> '' AND contact_id = (SELECT contact_id FROM conversations WHERE id = $1))
     OR (contact_phone <> '' AND contact_phone = (SELECT contact_phone FROM conversations WHERE id = $1))
`;

export async function listMessages(conversationId: string): Promise<MessageRecord[]> {
  return many<MessageRecord>(
    `SELECT id, conversation_id, direction, type, text, ${mediaUrlSql} AS media_url, created_at, origin, ${deliveryColumns}
     FROM messages WHERE conversation_id IN (${samePerson}) ORDER BY created_at ASC`,
    [conversationId],
  );
}

export async function recentMessages(conversationId: string, limit: number): Promise<MessageRecord[]> {
  const rows = await many<MessageRecord>(
    `SELECT id, conversation_id, direction, type, text, media_url, created_at, origin, ${deliveryColumns}
     FROM messages WHERE conversation_id IN (${samePerson}) ORDER BY created_at DESC LIMIT $2`,
    [conversationId, limit],
  );
  return rows.reverse();
}

export async function hasEvent(id: string): Promise<boolean> {
  const row = await one<{ id: string }>('SELECT id FROM events WHERE id = $1', [id]);
  return Boolean(row);
}

export async function insertEvent(input: {
  id: string;
  event: string;
  status: string;
  summary: string;
  payload: unknown;
  result: unknown;
}): Promise<void> {
  await run(
    `INSERT INTO events(id, event, status, summary, payload_json, result_json, created_at)
     VALUES($1, $2, $3, $4, $5, $6, $7)`,
    [
      input.id,
      input.event,
      input.status,
      input.summary,
      JSON.stringify(input.payload),
      JSON.stringify(input.result),
      now(),
    ],
  );
}

export async function listEvents(limit = 80) {
  return many<{
    id: string;
    event: string;
    status: string;
    summary: string;
    payload_json: string;
    result_json: string;
    created_at: string;
  }>(
    `SELECT id, event, status, summary, payload_json, result_json, created_at
     FROM events ORDER BY created_at DESC LIMIT $1`,
    [limit],
  );
}

export async function conversationInCompany(
  contactId: string,
  phone: string,
  companyId: string | null,
): Promise<boolean> {
  if (companyId === null) return true;
  if (!companyId) return false;
  const row = await one<{ ok: number }>(
    `SELECT 1 AS ok FROM contacts scoped
     WHERE scoped.hidden = 0
       AND scoped.company_odoo_id = $1
       AND (
         ($2 <> '' AND scoped.id = $2)
         OR (
           NOT EXISTS (SELECT 1 FROM contacts linked WHERE linked.id = $2)
           AND $3 <> ''
           AND regexp_replace(scoped.phone, '[^0-9]', '', 'g') <> ''
           AND right(regexp_replace(scoped.phone, '[^0-9]', '', 'g'), 11)
               = right(regexp_replace($3, '[^0-9]', '', 'g'), 11)
         )
       )
     LIMIT 1`,
    [companyId, contactId, phone],
  );
  return Boolean(row);
}

export async function dashboardCounts(companyId: string | null = null) {
  const params = companyId === null ? [] : [companyId];
  const contactScope = companyId === null ? '' : ` AND $1 <> '' AND company_odoo_id = $1`;
  const conversationScope = companyId === null ? '' : ` AND ${sqlConversationInCompany('conversations', '$1')}`;
  const messageScope = companyId === null ? '' : ` AND ${sqlConversationInCompany('conv', '$1')}`;
  const contacts = await one<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM contacts WHERE hidden = 0${contactScope}`,
    params,
  );
  const conversations = await one<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM (
       SELECT DISTINCT COALESCE(NULLIF(contact_id, ''), NULLIF(contact_phone, ''), id) AS person
       FROM conversations
       WHERE hidden = 0${conversationScope}
     ) people`,
    params,
  );
  const messages = await one<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     FROM messages msg
     JOIN conversations conv ON conv.id = msg.conversation_id
     WHERE conv.hidden = 0${messageScope}`,
    params,
  );
  return {
    contacts: contacts?.total ?? 0,
    conversations: conversations?.total ?? 0,
    messages: messages?.total ?? 0,
    events: messages?.total ?? 0,
  };
}
