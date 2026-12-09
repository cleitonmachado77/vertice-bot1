import { api } from './api.js';
import { escapeHtml } from './ui.js';

export async function loadEntityChoices() {
  const [me, companies] = await Promise.all([api('/api/me'), api('/api/forms/companies')]);
  const isAdm = Boolean(me?.isAdm || me?.user?.role === 'adm');
  return {
    isAdm,
    items: companies.items || [],
    lockedId: isAdm ? '' : String(me?.user?.companyOdooId || companies.activeId || ''),
  };
}

export function entityFieldHtml(choices, selected = '') {
  const current = choices.lockedId || selected;
  if (!choices.isAdm) {
    const name = choices.items.find((item) => item.id === current)?.name || 'Sua entidade';
    return `<label>Entidade</label><input type="hidden" name="companyOdooId" value="${escapeHtml(current)}" /><input value="${escapeHtml(name)}" readonly />`;
  }
  const options = choices.items
    .map(
      (item) =>
        `<option value="${escapeHtml(item.id)}"${item.id === selected ? ' selected' : ''}>${escapeHtml(item.name)}</option>`,
    )
    .join('');
  return `<label>Entidade</label><select name="companyOdooId" required><option value="">Selecione a entidade</option>${options}</select>`;
}
