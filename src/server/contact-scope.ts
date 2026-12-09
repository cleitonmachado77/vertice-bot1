import { one } from './db.js';
import { isAdm, type PublicUser } from './users.js';

/**
 * null: administrador da Reciclarenda, sem filtro.
 * string: gestor vê só essa entidade. Vazio não casa com contato nenhum.
 */
export function companyFilterOf(user: Pick<PublicUser, 'role' | 'companyOdooId'>): string | null {
  if (isAdm(user)) return null;
  return String(user.companyOdooId || '').trim();
}

/** Entidade gravada no contato. O gestor fica na própria; o administrador escolhe. */
export function assignedCompanyId(
  user: Pick<PublicUser, 'role' | 'companyOdooId'>,
  requested: string,
): string {
  if (!isAdm(user)) {
    const own = String(user.companyOdooId || '').trim();
    if (!own) throw new Error('Sua conta não está vinculada a uma entidade');
    return own;
  }
  const id = String(requested || '').trim();
  if (!id) throw new Error('Selecione a entidade do contato');
  return id;
}

export async function resolveContactCompany(user: PublicUser, requested: string): Promise<string> {
  const id = assignedCompanyId(user, requested);
  if (!isAdm(user)) return id;
  const row = await one<{ id: string }>(`SELECT id FROM forms_companies WHERE id = $1`, [id]);
  if (!row) throw new Error('Entidade não encontrada');
  return id;
}

export function contactInCompany(companyOdooId: string, filter: string | null): boolean {
  if (filter === null) return true;
  return Boolean(filter) && String(companyOdooId || '') === filter;
}

/** A conversa pertence à entidade do parâmetro ($1, $2, ...). */
export function sqlConversationInCompany(alias: string, param: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) throw new Error('Alias inválido');
  if (!/^\$\d+$/.test(param)) throw new Error('Parâmetro inválido');
  return `EXISTS (
    SELECT 1 FROM contacts scoped
    WHERE scoped.hidden = 0
      AND ${param} <> ''
      AND scoped.company_odoo_id = ${param}
      AND (
        scoped.id = ${alias}.contact_id
        OR (
          NOT EXISTS (SELECT 1 FROM contacts linked WHERE linked.id = ${alias}.contact_id)
          AND regexp_replace(scoped.phone, '[^0-9]', '', 'g') <> ''
          AND right(regexp_replace(${alias}.contact_phone, '[^0-9]', '', 'g'), 11)
              = right(regexp_replace(scoped.phone, '[^0-9]', '', 'g'), 11)
        )
      )
  )`;
}
