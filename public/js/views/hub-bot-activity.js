import { api } from '../api.js';
import { getActiveCompanyId } from '../company-switcher.js';
import { escapeHtml } from '../ui.js';

export function botActivityHtml() {
  return `
    <article class="card hub-dash-section hub-dash-wide hub-bot-activity" data-section="bot-activity">
      <div class="hub-dash-section-head">
        <h3>Últimos envios pelo bot</h3>
      </div>
      <ul class="hub-bot-list" id="hub-bot-list">
        <li class="hub-bot-empty">Carregando…</li>
      </ul>
    </article>`;
}

function whenLabel(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function itemHtml(item, showCompany) {
  const who = showCompany && item.company ? `${item.contact} · ${item.company}` : item.contact;
  return `
    <li class="hub-bot-item">
      <span class="hub-bot-when">${escapeHtml(whenLabel(item.completedAt))}</span>
      <span class="hub-bot-main">
        <strong>${escapeHtml(item.form)}</strong>
        ${item.summary ? `<span class="hub-bot-summary">${escapeHtml(item.summary)}</span>` : ''}
        ${item.recorded ? '' : '<span class="hub-bot-flag" title="O bot concluiu, mas nada foi lançado no Forms/Odoo">sem lançamento</span>'}
      </span>
      <span class="hub-bot-who">${escapeHtml(who || '—')}</span>
    </li>`;
}

export async function loadBotActivity(body, scope = 'hub') {
  const list = body.querySelector('#hub-bot-list');
  if (!list) return;
  try {
    const params = new URLSearchParams();
    if (scope === 'entity') {
      const companyId = getActiveCompanyId();
      if (companyId) params.set('companyId', companyId);
    }
    const query = params.toString();
    const data = await api(`/api/hub/bot-activity${query ? `?${query}` : ''}`);
    if (!list.isConnected) return;
    const items = data.items || [];
    list.innerHTML = items.length
      ? items.map((item) => itemHtml(item, data.scope === 'all')).join('')
      : '<li class="hub-bot-empty">Nenhum envio pelo bot ainda.</li>';
  } catch (error) {
    list.innerHTML = `<li class="hub-bot-empty">${escapeHtml(error.message || 'Envios indisponíveis')}</li>`;
  }
}
