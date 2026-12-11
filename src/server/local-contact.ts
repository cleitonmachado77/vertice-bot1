import { randomUUID } from 'node:crypto';
import { getSetting, many, one, run } from './db.js';
import { looksLikePhoneName, phonesMatch } from './phone.js';
import { getContact, type ContactRecord } from './store.js';
import { ensureConversation } from './thread.js';

const now = () => new Date().toISOString();

export async function createLocalContact(input: {
  name: string;
  phone: string;
  email: string;
  companyOdooId: string;
  allowReassign?: boolean;
}): Promise<ContactRecord> {
  const companyOdooId = String(input.companyOdooId || '').trim();
  if (!companyOdooId) throw new Error('Selecione a entidade do contato');
  const existing = await findContactByPhone(input.phone);
  if (existing) {
    const sameCompany = !existing.company_odoo_id || existing.company_odoo_id === companyOdooId;
    if (Number(existing.hidden) !== 1 || (!sameCompany && !input.allowReassign)) {
      throw new Error('Este número já está cadastrado');
    }
    await run(
      'UPDATE contacts SET hidden = 0, name = $2, email = $3, company_odoo_id = $4, updated_at = $5 WHERE id = $1',
      [existing.id, input.name, input.email, companyOdooId, now()],
    );
    await run('UPDATE conversations SET hidden = 0 WHERE contact_id = $1', [existing.id]);
    const restored = (await getContact(existing.id)) as ContactRecord;
    await ensureConversation({
      contactId: restored.id,
      name: restored.name,
      phone: restored.phone,
      channelId: getSetting('nevoa_channel_id'),
    });
    return restored;
  }
  const id = randomUUID();
  await run(
    `INSERT INTO contacts(
       id, name, phone, email, notes, prompt, instructions, tags_json, blocked, bot_enabled, roteiro_id,
       company_odoo_id, raw_json, updated_at
     ) VALUES($1, $2, $3, $4, '', '', '', '[]', 0, 1, '', $5, '{}', $6)`,
    [id, input.name, input.phone, input.email, companyOdooId, now()],
  );
  const created = (await getContact(id)) as ContactRecord;
  await ensureConversation({
    contactId: created.id,
    name: created.name,
    phone: created.phone,
    channelId: getSetting('nevoa_channel_id'),
  });
  return created;
}

export async function findContactByPhone(
  phone: string,
): Promise<{ id: string; hidden: number; name: string; phone: string; company_odoo_id: string } | undefined> {
  if (!phone.trim()) return undefined;
  const rows = await many<{ id: string; hidden: number; name: string; phone: string; company_odoo_id: string }>(
    `SELECT id, hidden, name, phone, COALESCE(company_odoo_id, '') AS company_odoo_id FROM contacts`,
  );
  return rows.find((row) => phonesMatch(row.phone, phone));
}

/** Liga contato local ao ID da Névoa e preserva nome cadastrado. */
export async function linkRemoteContact(input: {
  remoteId: string;
  phone: string;
  remoteName: string;
}): Promise<{ id: string; name: string }> {
  const local = await findContactByPhone(input.phone);
  if (local && local.id !== input.remoteId) {
    await moveContact(local.id, input.remoteId);
  }
  const current = await getContact(input.remoteId);
  const bestName =
    current && !looksLikePhoneName(current.name)
      ? current.name
      : local && !looksLikePhoneName(local.name)
        ? local.name
        : !looksLikePhoneName(input.remoteName)
          ? input.remoteName
          : current?.name || local?.name || input.remoteName || input.phone;

  if (current) {
    if (current.name !== bestName || (input.phone && current.phone !== input.phone)) {
      await run(`UPDATE contacts SET name = $2, phone = COALESCE(NULLIF($3, ''), phone), updated_at = $4 WHERE id = $1`, [
        input.remoteId,
        bestName,
        input.phone,
        now(),
      ]);
    }
  }

  await run(
    `UPDATE conversations
     SET contact_id = $1,
         contact_name = CASE
           WHEN contact_name ~ '[[:alpha:]]' THEN contact_name
           ELSE $2
         END,
         contact_phone = COALESCE(NULLIF($3, ''), contact_phone)
     WHERE contact_id = $1
        OR ($3 <> '' AND contact_phone <> '' AND (
          right(regexp_replace(contact_phone, '[^0-9]', '', 'g'), 8)
            = right(regexp_replace($3, '[^0-9]', '', 'g'), 8)
        ))`,
    [input.remoteId, bestName, input.phone],
  );

  return { id: input.remoteId, name: bestName };
}

export async function moveContact(fromId: string, toId: string): Promise<void> {
  if (fromId === toId) return;
  const target = await getContact(toId);
  if (target) {
    const source = await getContact(fromId);
    if (source) await mergeContactFields(source, toId);
    await reassign(fromId, toId);
    await run('DELETE FROM contacts WHERE id = $1', [fromId]);
    return;
  }
  await reassign(fromId, toId);
  await run('UPDATE contacts SET id = $1 WHERE id = $2', [toId, fromId]);
}

async function mergeContactFields(source: ContactRecord, toId: string): Promise<void> {
  const target = await getContact(toId);
  const name =
    target && !looksLikePhoneName(target.name)
      ? target.name
      : !looksLikePhoneName(source.name)
        ? source.name
        : target?.name || source.name;
  await run(
    `UPDATE contacts SET
       name = $2,
       email = CASE WHEN email = '' THEN $3 ELSE email END,
       notes = CASE WHEN notes = '' THEN $4 ELSE notes END,
       prompt = CASE WHEN prompt = '' THEN $5 ELSE prompt END,
       instructions = CASE WHEN instructions = '' THEN $6 ELSE instructions END,
       phone = CASE WHEN phone = '' THEN $7 ELSE phone END,
       company_odoo_id = CASE WHEN company_odoo_id = '' THEN $8 ELSE company_odoo_id END
     WHERE id = $1`,
    [toId, name, source.email, source.notes, source.prompt, source.instructions, source.phone, source.company_odoo_id || ''],
  );
}

async function reassign(fromId: string, toId: string): Promise<void> {
  await run('UPDATE contact_messages SET contact_id = $1 WHERE contact_id = $2', [toId, fromId]);
  await run('UPDATE dispatches SET contact_id = $1 WHERE contact_id = $2', [toId, fromId]);
  await run('UPDATE conversations SET contact_id = $1 WHERE contact_id = $2', [toId, fromId]);
  await run(
    `UPDATE questionnaire_assignments SET contact_id = $1
     WHERE contact_id = $2
       AND NOT EXISTS (
         SELECT 1 FROM questionnaire_assignments x
         WHERE x.questionnaire_id = questionnaire_assignments.questionnaire_id AND x.contact_id = $1
       )`,
    [toId, fromId],
  );
  await run('DELETE FROM questionnaire_assignments WHERE contact_id = $1', [fromId]);
  await run('UPDATE questionnaire_cycles SET contact_id = $1 WHERE contact_id = $2', [toId, fromId]);
  await reassignPresetRecipients(fromId, toId);
}

/** Destinatários dos padrões guardam o ID do contato em texto/JSON. */
async function reassignPresetRecipients(fromId: string, toId: string): Promise<void> {
  const quotedFrom = JSON.stringify(fromId);
  const quotedTo = JSON.stringify(toId);
  await run('UPDATE forms_presets SET bot_contact_id = $1 WHERE bot_contact_id = $2', [toId, fromId]);
  await run(
    `UPDATE forms_presets SET bot_also_contact_ids = replace(bot_also_contact_ids, $2, $1)
     WHERE position($2 in bot_also_contact_ids) > 0`,
    [quotedTo, quotedFrom],
  );
  const agro = await one<{ presets: string | null; producers: string | null }>(
    `SELECT to_regclass('agro_presets')::text AS presets, to_regclass('agro_producers')::text AS producers`,
  );
  if (agro?.producers) {
    await run('UPDATE agro_producers SET contact_id = $1 WHERE contact_id = $2', [toId, fromId]);
  }
  if (agro?.presets) {
    await run('UPDATE agro_presets SET bot_contact_id = $1 WHERE bot_contact_id = $2', [toId, fromId]);
    await run(
      `UPDATE agro_presets SET bot_contact_ids = replace(bot_contact_ids, $2, $1)
       WHERE position($2 in bot_contact_ids) > 0`,
      [quotedTo, quotedFrom],
    );
  }
}
