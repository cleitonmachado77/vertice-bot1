import { api } from './api.js';
import { escapeHtml, toast } from './ui.js';

const STORAGE_KEY = 'vertice-company-switcher';
const CACHE_TTL_MS = 5 * 60 * 1000;

/** Empresa padrão (Reciclarenda) — mesmo id do Odoo/backend. */
export const DEFAULT_COMPANY_ODOO_ID = '1';

let cached = null;
let fetching = null;

export function clearCompaniesCache() {
  cached = null;
  fetching = null;
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/** Empresa ativa no seletor (ou no cache da sessão). */
export function getActiveCompanyId() {
  const data = cached || readStored();
  return String(data?.activeId || '').trim();
}

/** Indica se a empresa ativa é a Reciclarenda (visão unificada nos dashboards). */
export function isReciclarendaActive() {
  const id = getActiveCompanyId();
  return !id || id === DEFAULT_COMPANY_ODOO_ID;
}

/** Dashboard consolidado do WEB desativado (todas as entidades usam a página Início). */
export function isHubDashboardAvailable() {
  return false;
}

/** Dashboard do módulo RSU disponível para todas as entidades (incluindo Reciclarenda). */
export function isRsuDashboardAvailable() {
  return true;
}

/** Entrada padrão do Vértice RSU conforme o perfil. */
export function formsHomeHash() {
  return isRsuDashboardAvailable() ? '#/forms/dashboard' : '#/forms/recebimento';
}

/** Nome completo da empresa no seletor (sem abreviar). */
export function principalCompanyName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ');
}

function displayCompanyName(name) {
  return principalCompanyName(name);
}

function readStored() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data?.items?.length) return null;
    return data;
  } catch {
    return null;
  }
}

function writeStored(data) {
  try {
    const active = data.items?.find((item) => item.id === data.activeId) || data.items?.[0] || null;
    sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        items: data.items || [],
        activeId: active?.id || data.activeId || '',
        at: Date.now(),
      }),
    );
  } catch {
    /* ignore quota */
  }
}

export async function loadCompanies(force = false) {
  if (!force && cached?.at && Date.now() - cached.at < CACHE_TTL_MS) return cached;
  if (!force && fetching) return fetching;
  fetching = api('/api/forms/companies')
    .then((data) => {
      cached = { ...data, at: Date.now() };
      writeStored(cached);
      return cached;
    })
    .finally(() => {
      fetching = null;
    });
  return fetching;
}

export async function mountCompanySwitcher(host, me = null) {
  if (!host) return;
  host._sessionMe = me || host._sessionMe || null;

  const instant = cached || readStored();
  if (instant?.items?.length) {
    paintSwitcher(host, instant, { me: host._sessionMe });
  } else {
    paintSwitcher(host, { items: [], activeId: '', canSwitchCompany: true }, { pending: true, me: host._sessionMe });
  }

  try {
    const data = await loadCompanies(false);
    if (!host.isConnected) return;
    paintSwitcher(host, data, { me: host._sessionMe });
  } catch (error) {
    if (!host.isConnected) return;
    if (!host.querySelector('[data-company-switcher]')) {
      paintSwitcher(host, { items: [], activeId: '' }, { error: error.message, me: host._sessionMe });
    }
  }
}

/** Badge somente leitura com a entidade do Gestor Entidade. */
export async function mountEntityBadge(host, me = null) {
  if (!host) return;
  const companyId = String(me?.user?.companyOdooId || '').trim();

  const paint = (name, meta = {}) => {
    const pending = Boolean(meta.pending);
    const label = pending ? '…' : displayCompanyName(name || meta.error || 'Entidade');
    host.innerHTML = `
      <div class="entity-badge${pending ? ' is-pending' : ''}" data-entity-badge title="${escapeHtml(name || meta.error || '')}">
        <span class="entity-badge-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8">
            <path d="M3 21h18M5 21V7l7-4 7 4v14M9 21v-6h6v6"/>
          </svg>
        </span>
        <span class="entity-badge-text">
          <span class="entity-badge-kicker">Entidade</span>
          <span class="entity-badge-name">${escapeHtml(label)}</span>
        </span>
      </div>`;
  };

  const instant = cached || readStored();
  const instantActive =
    instant?.items?.find((item) => item.id === (companyId || instant.activeId)) || instant?.items?.[0];
  if (instantActive?.name) paint(instantActive.name);
  else paint('', { pending: true });

  try {
    const data = await loadCompanies(false);
    if (!host.isConnected) return;
    const active =
      data.items?.find((item) => item.id === (companyId || data.activeId)) ||
      data.active ||
      data.items?.[0];
    paint(active?.name || '');
  } catch (error) {
    if (!host.isConnected) return;
    if (!host.querySelector('[data-entity-badge]')) paint('', { error: error.message });
  }
}

function canSwitch(data, me) {
  if (data?.canSwitchCompany === false) return false;
  if (me?.user?.role === 'user') return false;
  return true;
}

/** Logos por empresa (Odoo res.company id). */
const COMPANY_LOGOS = {
  '1': '/logo-reciclarenda.jpg',
  '2': '/company-logos/2.jpg',
  '7': '/company-logos/7.jpg',
  '10': '/company-logos/10.jpg',
  '11': '/company-logos/11.png',
  '15': '/company-logos/15.jpg',
  '20': '/company-logos/20.jpg',
  '21': '/company-logos/21.jpg',
  '22': '/company-logos/22.jpg',
};

function foldSearch(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function paintSwitcher(host, data, meta = {}) {
  const me = meta.me || host._sessionMe || null;
  const switchable = canSwitch(data, me);
  const items = data.items || [];
  const activeId = data.activeId || '';
  const active = items.find((item) => item.id === activeId) || items[0];
  const pending = Boolean(meta.pending);
  const error = meta.error || '';

  const label = pending
    ? '…'
    : error
      ? 'Sem empresas'
      : displayCompanyName(active?.name || 'Selecionar');

  const logoUrl = COMPANY_LOGOS[String(active?.id || '')] || '';
  const iconHtml = logoUrl
    ? `<span class="company-switcher-icon is-logo" aria-hidden="true"><img src="${escapeHtml(logoUrl)}" alt="" class="company-switcher-logo" /></span>`
    : `<span class="company-switcher-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8">
            <path d="M3 21h18M5 21V7l7-4 7 4v14M9 21v-6h6v6"/>
          </svg>
        </span>`;

  host.innerHTML = `
    <div class="company-switcher${pending ? ' is-pending' : ''}${switchable ? '' : ' is-locked'}" data-company-switcher>
      <button type="button" class="company-switcher-btn" data-company-toggle
        aria-haspopup="listbox" aria-expanded="false"
        ${pending || (!items.length && !error) || !switchable ? 'disabled' : ''}
        title="${escapeHtml(error || active?.name || 'Empresa')}">
        ${iconHtml}
        <span class="company-switcher-text">
          <span class="company-switcher-kicker">${
            switchable && active?.id === '1' ? 'Todas' : switchable ? 'Empresa' : 'Sua empresa'
          }</span>
          <span class="company-switcher-name">${escapeHtml(label)}</span>
        </span>
        ${switchable ? '<span class="company-switcher-caret" aria-hidden="true">▾</span>' : ''}
      </button>
      ${
        switchable
          ? `<div class="company-switcher-menu" hidden role="listbox">
        <div class="company-switcher-search-wrap">
          <input type="search" class="company-switcher-search" data-company-search
            placeholder="Pesquisar cooperativa…" aria-label="Pesquisar cooperativa" autocomplete="off" />
        </div>
        ${
          items.length
            ? items
                .map(
                  (item) => `
          <button type="button" class="company-switcher-option${item.id === active?.id ? ' is-active' : ''}"
            role="option" data-company-id="${escapeHtml(item.id)}" aria-selected="${item.id === active?.id}"
            data-search-text="${escapeHtml(foldSearch(`${item.name} ${item.vat || ''}`))}"
            title="${escapeHtml(item.name)}">
            <strong>${escapeHtml(displayCompanyName(item.name))}</strong>
            <span>${escapeHtml([item.vat && `CNPJ ${item.vat}`, item.currency].filter(Boolean).join(' · ') || 'Odoo')}</span>
          </button>`,
                )
                .join('')
            : `<p class="company-switcher-empty-msg muted">${escapeHtml(error || 'Nenhuma empresa carregada')}</p>`
        }
        <p class="company-switcher-empty-msg muted" data-company-no-match hidden>Nenhuma cooperativa encontrada</p>
        <button type="button" class="company-switcher-option company-switcher-sync" data-sync-companies>
          Atualizar lista do Odoo
        </button>
      </div>`
          : ''
      }
    </div>`;

  if (switchable) bindSwitcher(host);
}

function bindSwitcher(host) {
  const toggle = host.querySelector('[data-company-toggle]');
  const menu = host.querySelector('.company-switcher-menu');
  const search = host.querySelector('[data-company-search]');
  const noMatch = host.querySelector('[data-company-no-match]');
  const optionButtons = [...host.querySelectorAll('[data-company-id]')];
  if (!toggle || !menu) return;

  const filterOptions = (query) => {
    const q = foldSearch(query);
    let visible = 0;
    for (const btn of optionButtons) {
      const hay = btn.getAttribute('data-search-text') || '';
      const match = !q || hay.includes(q);
      btn.hidden = !match;
      if (match) visible += 1;
    }
    if (noMatch) noMatch.hidden = visible > 0 || !optionButtons.length;
  };

  const close = () => {
    menu.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
  };

  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    if (toggle.disabled) return;
    const open = menu.hidden;
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      if (search) {
        search.value = '';
        filterOptions('');
        setTimeout(() => search.focus(), 0);
      }
      const onDoc = () => close();
      setTimeout(() => document.addEventListener('click', onDoc, { once: true }), 0);
    }
  });

  menu.addEventListener('click', (event) => event.stopPropagation());

  search?.addEventListener('input', () => filterOptions(search.value));
  search?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      close();
      toggle.focus();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const first = optionButtons.find((btn) => !btn.hidden);
      first?.click();
    }
  });

  optionButtons.forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-company-id');
      try {
        const data = await api('/api/forms/companies/active', { method: 'PUT', body: { activeId: id } });
        cached = { ...data, at: Date.now() };
        writeStored(cached);
        close();
        paintSwitcher(host, cached, { me: host._sessionMe });
        window.dispatchEvent(new CustomEvent('vertice:company-changed', { detail: { activeId: id } }));
        toast('Empresa ativa atualizada');
      } catch (error) {
        toast(error.message);
      }
    });
  });

  host.querySelector('[data-sync-companies]')?.addEventListener('click', async () => {
    try {
      const data = await api('/api/forms/companies/sync', { method: 'POST', body: {} });
      cached = { ...data, at: Date.now() };
      writeStored(cached);
      paintSwitcher(host, cached, { me: host._sessionMe });
      toast('Empresas sincronizadas');
    } catch (error) {
      toast(error.message);
    }
  });
}
