import { icon } from './icons.js';
import { escapeHtml } from './ui.js';

const WEEKDAYS = ['S', 'T', 'Q', 'Q', 'S', 'S', 'D'];
const MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

let state = null;

export function isoLocal(date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function parseIso(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '').slice(0, 10));
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
}

function dateBr(iso) {
  const [year, month, day] = iso.split('-');
  return `${day}/${month}/${year}`;
}

export function currentMonthRange() {
  const now = new Date();
  return {
    from: isoLocal(new Date(now.getFullYear(), now.getMonth(), 1)),
    to: isoLocal(new Date(now.getFullYear(), now.getMonth() + 1, 0)),
  };
}

/** Botão que abre o calendário; o `id` identifica o filtro no listener da tela. */
export function rangeTriggerHtml(id, { from, to } = {}) {
  return `<button type="button" class="drp-trigger" id="${escapeHtml(id)}" aria-haspopup="dialog">
    <span>${escapeHtml(formatRangeLabel(from, to))}</span>
    ${icon('calendar')}
  </button>`;
}

export function formatRangeLabel(from, to) {
  if (!from || !to) return 'Todo o período';
  return from === to ? dateBr(from) : `${dateBr(from)} a ${dateBr(to)}`;
}

function shortcuts() {
  const today = new Date();
  const monday = new Date(today);
  monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  const last30 = new Date(today);
  last30.setDate(today.getDate() - 29);
  const y = today.getFullYear();
  const m = today.getMonth();
  return [
    ['Hoje', isoLocal(today), isoLocal(today)],
    ['Esta semana', isoLocal(monday), isoLocal(sunday)],
    ['Este mês', isoLocal(new Date(y, m, 1)), isoLocal(new Date(y, m + 1, 0))],
    ['Mês anterior', isoLocal(new Date(y, m - 1, 1)), isoLocal(new Date(y, m, 0))],
    ['Últimos 30 dias', isoLocal(last30), isoLocal(today)],
    ['Todo o período', '', ''],
  ];
}

function dayClasses(iso, month) {
  const { from, to, pickStart } = state;
  const classes = ['drp-day'];
  if (parseIso(iso).getMonth() !== month) classes.push('is-outside');
  if (iso === isoLocal(new Date())) classes.push('is-today');
  if (pickStart) {
    if (iso === pickStart) classes.push('is-start', 'is-end');
  } else if (from && to) {
    if (iso >= from && iso <= to) classes.push('in-range');
    if (iso === from) classes.push('is-start');
    if (iso === to) classes.push('is-end');
  }
  return classes.join(' ');
}

function daysHtml() {
  const year = state.cursor.getFullYear();
  const month = state.cursor.getMonth();
  const first = new Date(year, month, 1);
  const start = new Date(first);
  start.setDate(1 - ((first.getDay() + 6) % 7));
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const day = new Date(start);
    day.setDate(start.getDate() + i);
    const iso = isoLocal(day);
    cells.push(`<button type="button" class="${dayClasses(iso, month)}" data-drp-day="${iso}">${day.getDate()}</button>`);
  }
  const monthName = first.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  const title = monthName.charAt(0).toUpperCase() + monthName.slice(1);
  return `
    <div class="drp-head">
      <button type="button" class="drp-nav" data-drp-step="-1" aria-label="Mês anterior">‹</button>
      <button type="button" class="drp-title" data-drp-view="months" title="Escolher por meses">${escapeHtml(title)}</button>
      <button type="button" class="drp-nav" data-drp-step="1" aria-label="Próximo mês">›</button>
    </div>
    <div class="drp-grid drp-weekdays">${WEEKDAYS.map((day) => `<span>${day}</span>`).join('')}</div>
    <div class="drp-grid">${cells.join('')}</div>`;
}

function monthClasses(year, month) {
  const first = isoLocal(new Date(year, month, 1));
  const last = isoLocal(new Date(year, month + 1, 0));
  const classes = ['drp-month'];
  if (state.pickStart) {
    if (state.pickStart === first) classes.push('is-start', 'is-end');
  } else if (state.from && state.to && first <= state.to && last >= state.from) {
    classes.push('in-range');
  }
  return classes.join(' ');
}

function monthsHtml() {
  const year = state.cursor.getFullYear();
  return `
    <div class="drp-head">
      <button type="button" class="drp-nav" data-drp-step="-12" aria-label="Ano anterior">‹</button>
      <button type="button" class="drp-title" data-drp-view="days" title="Escolher por dias">${year}</button>
      <button type="button" class="drp-nav" data-drp-step="12" aria-label="Próximo ano">›</button>
    </div>
    <div class="drp-months">
      ${MONTHS.map(
        (label, month) =>
          `<button type="button" class="${monthClasses(year, month)}" data-drp-month="${isoLocal(new Date(year, month, 1))}">${label}</button>`,
      ).join('')}
    </div>`;
}

function hintText() {
  if (state.view === 'months') {
    return state.pickStart ? 'Agora escolha o mês final.' : 'Clique no mês inicial e depois no final.';
  }
  return state.pickStart ? 'Agora escolha o dia final.' : 'Clique no dia inicial e depois no final.';
}

function render() {
  const { popover } = state;
  popover.innerHTML = `
    <div class="drp-shortcuts">
      ${shortcuts()
        .map(
          ([label, from, to]) =>
            `<button type="button" class="drp-shortcut" data-drp-from="${from}" data-drp-to="${to}">${escapeHtml(label)}</button>`,
        )
        .join('')}
    </div>
    <div class="drp-calendar">
      ${state.view === 'months' ? monthsHtml() : daysHtml()}
      <p class="drp-hint muted">${escapeHtml(hintText())}</p>
    </div>`;
}

function position() {
  const { popover, anchor } = state;
  const rect = anchor.getBoundingClientRect();
  const width = popover.offsetWidth;
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  popover.style.top = `${rect.bottom + window.scrollY + 6}px`;
  popover.style.left = `${left + window.scrollX}px`;
}

function apply(from, to) {
  const done = state.onApply;
  const [start, end] = from && to && from > to ? [to, from] : [from, to];
  closeDateRangePicker();
  done({ from: start, to: end });
}

function onPick(iso, toIso) {
  if (!state.pickStart) {
    state.pickStart = iso;
    render();
    return;
  }
  const start = state.pickStart;
  apply(start < iso ? start : iso, toIso(start < iso ? iso : start));
}

function monthEnd(iso) {
  const date = parseIso(iso);
  return isoLocal(new Date(date.getFullYear(), date.getMonth() + 1, 0));
}

function onClick(event) {
  const target = event.target.closest('button');
  if (!target || !state) return;
  if (target.dataset.drpFrom !== undefined) {
    apply(target.dataset.drpFrom, target.dataset.drpTo);
    return;
  }
  if (target.dataset.drpStep) {
    const step = Number(target.dataset.drpStep);
    state.cursor = new Date(state.cursor.getFullYear(), state.cursor.getMonth() + step, 1);
  } else if (target.dataset.drpView) {
    state.view = target.dataset.drpView;
    state.pickStart = null;
  } else if (target.dataset.drpDay) {
    onPick(target.dataset.drpDay, (iso) => iso);
    return;
  } else if (target.dataset.drpMonth) {
    onPick(target.dataset.drpMonth, monthEnd);
    return;
  }
  render();
}

function onOutside(event) {
  if (!state) return;
  if (state.popover.contains(event.target) || state.anchor.contains(event.target)) return;
  closeDateRangePicker();
}

function onKey(event) {
  if (event.key === 'Escape') closeDateRangePicker();
}

export function closeDateRangePicker() {
  if (!state) return;
  state.popover.remove();
  document.removeEventListener('mousedown', onOutside, true);
  document.removeEventListener('keydown', onKey, true);
  state = null;
}

/** Abre o calendário sob `anchor`; `onApply({ from, to })` recebe ISO (vazios = todo o período). */
export function openDateRangePicker(anchor, { from = '', to = '' } = {}, onApply) {
  const reopen = state?.anchor === anchor;
  closeDateRangePicker();
  if (reopen) return;
  const popover = document.createElement('div');
  popover.className = 'drp-popover';
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Selecionar período');
  document.body.appendChild(popover);
  const base = parseIso(from) || new Date();
  state = {
    popover,
    anchor,
    onApply,
    from,
    to,
    pickStart: null,
    view: 'days',
    cursor: new Date(base.getFullYear(), base.getMonth(), 1),
  };
  popover.addEventListener('click', onClick);
  document.addEventListener('mousedown', onOutside, true);
  document.addEventListener('keydown', onKey, true);
  render();
  position();
}
