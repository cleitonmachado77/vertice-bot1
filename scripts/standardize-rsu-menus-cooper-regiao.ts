/**
 * Padroniza menus RSU das entidades ativas no formato da Cooper Região (empresa 20)
 * e reapontar/recria contatos órfãos (Sertanópolis, Rolândia, Florestópolis).
 *
 *   npx tsx scripts/standardize-rsu-menus-cooper-regiao.ts
 */
import { closeDatabase, initDatabase, many, one, run, setSetting } from '../src/server/db.js';
import { loadEnv } from '../src/server/env.js';
import {
  createFormPreset,
  getFormPresetById,
  updateFormPreset,
  type FormPreset,
  type FormPresetInput,
} from '../src/server/forms-presets.js';
import { createLocalContact, findContactByPhone } from '../src/server/local-contact.js';
import { normalizeWhatsappPhone } from '../src/server/phone.js';
import { RSU_FARDO_MENU_NAMES } from '../src/server/rsu-fardo-menu.js';

const SOURCE_COMPANY_ID = '20';

const CANONICAL_NAMES = [
  RSU_FARDO_MENU_NAMES.recebimento,
  RSU_FARDO_MENU_NAMES.separacao,
  RSU_FARDO_MENU_NAMES.converter,
  RSU_FARDO_MENU_NAMES.entrega,
  RSU_FARDO_MENU_NAMES.venda,
] as const;

type TargetConfig = {
  companyId: string;
  label: string;
  /** Mantém horário/frequência da entidade; não copia agenda da Cooper Região. */
  frequency: 'daily' | 'weekdays' | 'weekly';
  sendTime: string;
  contactName: string;
  phoneRaw: string;
  /** Se true, recria/atualiza contato pelo telefone do seed. */
  ensureContact: boolean;
};

const TARGETS: TargetConfig[] = [
  {
    companyId: '7',
    label: 'Recicla Brasil',
    frequency: 'daily',
    sendTime: '08:00',
    contactName: 'Franciele',
    phoneRaw: '43 99925-1294',
    ensureContact: true,
  },
  {
    companyId: '9',
    label: 'Sertanópolis',
    frequency: 'weekdays',
    sendTime: '17:00',
    contactName: 'Karol - Sertanopolis',
    phoneRaw: '43 99118-1953',
    ensureContact: true,
  },
  {
    companyId: '12',
    label: 'Cooperjaty',
    frequency: 'weekdays',
    sendTime: '17:00',
    contactName: 'Vanessa - Cooperjaty',
    phoneRaw: '43 99108-5221',
    ensureContact: true,
  },
  {
    companyId: '16',
    label: 'Rolândia',
    frequency: 'weekdays',
    sendTime: '17:00',
    contactName: 'Valmir Machado - Rolândia',
    phoneRaw: '43 99121-7071',
    ensureContact: true,
  },
  {
    companyId: '20',
    label: 'Cooper Região',
    frequency: 'weekdays',
    sendTime: '15:50',
    contactName: 'Patricia - Cooper Região',
    phoneRaw: '43 99987-0158',
    ensureContact: true,
  },
  {
    companyId: '22',
    label: 'Florestópolis',
    frequency: 'weekdays',
    sendTime: '15:00',
    contactName: 'Erica - ATAF - Florestopolis',
    phoneRaw: '43 99604-3977',
    ensureContact: true,
  },
];

async function ensureContact(name: string, phoneRaw: string, companyOdooId: string): Promise<string> {
  const phone = `+${normalizeWhatsappPhone(phoneRaw)}`;
  const existing = await findContactByPhone(phone);
  if (existing && Number(existing.hidden) !== 1) {
    await run(
      `UPDATE contacts SET name = $2, phone = $3, bot_enabled = 1, updated_at = $4 WHERE id = $1`,
      [existing.id, name, phone, new Date().toISOString()],
    );
    console.log(`  contato OK: ${name} (${phone}) id=${existing.id}`);
    return existing.id;
  }
  if (existing && Number(existing.hidden) === 1) {
    const restored = await createLocalContact({ name, phone, email: '', companyOdooId });
    console.log(`  contato restaurado: ${name} (${phone}) id=${restored.id}`);
    return restored.id;
  }
  const created = await createLocalContact({ name, phone, email: '', companyOdooId });
  console.log(`  contato criado: ${name} (${phone}) id=${created.id}`);
  return created.id;
}

function payloadFromSource(
  source: FormPreset,
  opts: {
    contactId: string;
    frequency: TargetConfig['frequency'];
    sendTime: string;
    sortOrder: number;
  },
): FormPresetInput {
  return {
    kind: source.kind,
    name: source.name,
    title: source.title,
    status: source.status,
    header: { ...source.header },
    lines: source.lines.map((line) => ({ values: { ...line.values } })),
    visible: {
      title: source.visible.title,
      status: source.visible.status,
      header: [...source.visible.header],
      lines: [...source.visible.lines],
    },
    bot_enabled: true,
    bot_frequency: opts.frequency,
    bot_weekday: 1,
    bot_send_time: opts.sendTime,
    bot_template_id: source.bot_template_id,
    bot_contact_id: opts.contactId,
    bot_also_contact_ids: [],
    bot_rules: { ...source.bot_rules },
    sort_order: opts.sortOrder,
  };
}

loadEnv();
await initDatabase();

try {
  const sourceRows = await many<{ id: string; name: string; kind: string; sort_order: number }>(
    `SELECT id, name, kind, COALESCE(sort_order, 0)::int AS sort_order
     FROM forms_presets
     WHERE company_odoo_id = $1
       AND name = ANY($2::text[])
     ORDER BY
       CASE kind
         WHEN 'purchase' THEN 1
         WHEN 'product' THEN 2
         WHEN 'production' THEN 3
         WHEN 'sale' THEN 4
         ELSE 9
       END,
       sort_order,
       name`,
    [SOURCE_COMPANY_ID, [...CANONICAL_NAMES]],
  );

  if (sourceRows.length < CANONICAL_NAMES.length) {
    throw new Error(
      `Cooper Região incompleta: achou ${sourceRows.length}/${CANONICAL_NAMES.length} menus. Nomes: ${sourceRows.map((r) => r.name).join(', ')}`,
    );
  }

  const sourcePresets: FormPreset[] = [];
  for (const row of sourceRows) {
    const preset = await getFormPresetById(row.id);
    if (!preset) throw new Error(`Preset fonte ${row.id} não carregou`);
    sourcePresets.push(preset);
  }

  console.log('=== Fonte: Cooper Região ===');
  for (const preset of sourcePresets) {
    console.log(`  ${preset.kind} · ${preset.name} (sort=${preset.sort_order})`);
  }

  for (const target of TARGETS) {
    console.log(`\n=== [${target.companyId}] ${target.label} ===`);
    const company = await one<{ id: string; name: string }>(
      `SELECT id, name FROM forms_companies WHERE id = $1`,
      [target.companyId],
    );
    if (!company) {
      console.warn(`  empresa ${target.companyId} não encontrada — pulando`);
      continue;
    }

    const contactId = await ensureContact(target.contactName, target.phoneRaw, target.companyId);
    await setSetting('odoo_active_company_id', target.companyId);

    for (const source of sourcePresets) {
      const sortOrder =
        source.name === RSU_FARDO_MENU_NAMES.entrega
          ? Math.max(1, source.sort_order || 1)
          : source.sort_order || 0;
      const payload = payloadFromSource(source, {
        contactId,
        frequency: target.frequency,
        sendTime: target.sendTime,
        sortOrder,
      });

      const already = await one<{ id: string }>(
        `SELECT id FROM forms_presets
         WHERE company_odoo_id = $1 AND kind = $2 AND lower(name) = lower($3)
         LIMIT 1`,
        [target.companyId, source.kind, source.name],
      );

      let saved: FormPreset;
      if (already?.id) {
        saved = await updateFormPreset(already.id, payload);
        console.log(`  atualizado: ${saved.kind} · ${saved.name}`);
      } else {
        saved = await createFormPreset(payload);
        console.log(`  criado: ${saved.kind} · ${saved.name}`);
      }
    }

    await run(
      `INSERT INTO contact_reminder_schedules(contact_id, send_time, days, updated_at)
       VALUES($1, $2, $3, $4)
       ON CONFLICT(contact_id) DO UPDATE SET
         send_time = excluded.send_time,
         days = excluded.days,
         updated_at = excluded.updated_at`,
      [contactId, target.sendTime, target.frequency, new Date().toISOString()],
    );
  }

  console.log('\n=== Validação final ===');
  for (const target of TARGETS) {
    const rows = await many<{
      name: string;
      bot_enabled: number;
      bot_send_time: string;
      bot_contact_id: string;
      sort_order: number;
    }>(
      `SELECT name, COALESCE(bot_enabled,0)::int AS bot_enabled, bot_send_time,
              COALESCE(bot_contact_id,'') AS bot_contact_id,
              COALESCE(sort_order,0)::int AS sort_order
       FROM forms_presets
       WHERE company_odoo_id = $1 AND name = ANY($2::text[])
       ORDER BY
         CASE kind WHEN 'purchase' THEN 1 WHEN 'product' THEN 2 WHEN 'production' THEN 3 WHEN 'sale' THEN 4 ELSE 9 END,
         sort_order, name`,
      [target.companyId, [...CANONICAL_NAMES]],
    );
    const contactOk = rows.every((r) => r.bot_contact_id);
    const allOn = rows.every((r) => r.bot_enabled === 1);
    const names = rows.map((r) => r.name).join(' | ');
    console.log(
      `[${target.companyId}] ${target.label}: ${rows.length}/5 · bot=${allOn ? 'ON' : 'parcial'} · contato=${contactOk ? 'OK' : 'FALTA'} · ${target.frequency} ${target.sendTime}`,
    );
    console.log(`   ${names}`);
  }
} finally {
  await closeDatabase();
}
