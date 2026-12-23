import { many } from './db.js';

export type BotActivityItem = {
  cycleId: string;
  contact: string;
  company: string;
  form: string;
  summary: string;
  completedAt: string;
};

/** Últimos formulários concluídos pelo WhatsApp. `agro` traz só o Vértice Agro; `rsu`, todo o resto. */
export async function hubBotActivityPayload(companyOdooId?: string, limit = 8, module: '' | 'agro' | 'rsu' = '') {
  const rows = await many<{
    cycle_id: string;
    contact: string;
    company: string;
    form: string;
    answers: string | null;
    doc_titles: string | null;
    completed_at: string;
  }>(
    `SELECT cy.id AS cycle_id,
            COALESCE(NULLIF(ct.name, ''), ct.phone, '') AS contact,
            COALESCE(fc.name, '') AS company,
            q.name AS form,
            (SELECT string_agg(a.answer_text, E'\\n' ORDER BY a.created_at)
             FROM questionnaire_answers a WHERE a.cycle_id = cy.id) AS answers,
            (SELECT string_agg(d.title, ', ' ORDER BY d.created_at)
             FROM forms_documents d
             WHERE d.header_json LIKE '%"source_cycle_id":"' || cy.id || '"%') AS doc_titles,
            cy.completed_at
     FROM questionnaire_cycles cy
     JOIN questionnaires q ON q.id = cy.questionnaire_id
     LEFT JOIN contacts ct ON ct.id = cy.contact_id
     LEFT JOIN forms_companies fc ON fc.id = q.company_odoo_id
     WHERE cy.status = 'completed'
       AND cy.completed_at <> ''
       AND ($1 = '' OR q.company_odoo_id = $1)
       AND ($3 = '' OR (COALESCE(q.form_kind, '') LIKE 'agro_%' OR q.id LIKE 'agro-preset:%') = ($3 = 'agro'))
     ORDER BY cy.completed_at DESC
     LIMIT $2`,
    [companyOdooId || '', limit, module],
  );
  const items: BotActivityItem[] = rows.map((row) => ({
    cycleId: row.cycle_id,
    contact: row.contact,
    company: row.company,
    form: formLabel(row.form),
    summary: countsSummary(row.answers || '') || row.doc_titles || '',
    completedAt: row.completed_at,
  }));
  return { scope: companyOdooId ? 'entity' : 'all', items };
}

function formLabel(name: string): string {
  const clean = String(name || '').replace(/^\[(Forms|Agro)\]\s*/i, '').trim();
  const parts = clean.split('·').map((part) => part.trim()).filter(Boolean);
  return parts[parts.length - 1] || clean;
}

type CountRow = { code?: string; bags?: string | number; fardos?: string | number; quantity?: string | number };

/** Respostas de bag/fardo são JSON por sigla: “20 PET → 20 fardos” ou “20 PET”. */
export function countsSummary(answers: string): string {
  const parts: string[] = [];
  for (const line of answers.split('\n')) {
    const rows = parseCounts(line.trim());
    for (const row of rows) {
      if (!row.code) continue;
      if (row.bags != null && row.fardos != null) {
        parts.push(`${row.bags} ${row.code} → ${row.fardos} ${Number(row.fardos) === 1 ? 'fardo' : 'fardos'}`);
      }
      else if (row.quantity != null) parts.push(`${row.quantity} ${row.code}`);
    }
  }
  return parts.join(', ');
}

function parseCounts(text: string): CountRow[] {
  if (!text.startsWith('[')) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? (parsed as CountRow[]) : [];
  } catch {
    return [];
  }
}
