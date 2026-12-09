import { rangeTriggerHtml } from '../date-range-picker.js';
import { escapeHtml } from '../ui.js';

export function defaultDeliveryFilters() {
  return { partner: '', product: '', origin: '', from: '', to: '' };
}

function productKey(item, plantings) {
  const planting = (plantings || []).find((entry) => entry.id === item.plantingId);
  return planting?.productId || item.productName || '';
}

function partnerKey(item) {
  return item.partnerId || item.partnerName || '';
}

function uniqueOptions(deliveries, keyOf, labelOf) {
  const map = new Map();
  for (const item of deliveries) {
    const key = keyOf(item);
    if (key && !map.has(key)) map.set(key, labelOf(item) || key);
  }
  return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'));
}

function filterOptions(data) {
  const deliveries = data.deliveries || [];
  return {
    partner: uniqueOptions(deliveries, partnerKey, (item) => item.partnerName),
    product: uniqueOptions(deliveries, (item) => productKey(item, data.plantings), (item) => item.productName),
    origin: uniqueOptions(deliveries, (item) => item.propertyName, (item) => item.propertyName),
  };
}

/** Descarta seleções que não existem mais (ex.: troca de empresa). */
function sanitize(filters, options) {
  const clean = { ...defaultDeliveryFilters(), ...filters };
  for (const field of ['partner', 'product', 'origin']) {
    if (clean[field] && !options[field].some(([key]) => key === clean[field])) clean[field] = '';
  }
  if (!clean.from || !clean.to) clean.from = clean.to = '';
  return clean;
}

export function filterDeliveries(data, filters) {
  return (data.deliveries || []).filter((item) => {
    if (filters.partner && partnerKey(item) !== filters.partner) return false;
    if (filters.product && productKey(item, data.plantings) !== filters.product) return false;
    if (filters.origin && item.propertyName !== filters.origin) return false;
    if (filters.from && (item.deliveredOn < filters.from || item.deliveredOn > filters.to)) return false;
    return true;
  });
}

function select(field, label, all, options, selected) {
  return `<label class="forms-filter-partner">${escapeHtml(label)}
    <select data-delivery-filter="${field}">
      <option value="">${escapeHtml(all)}</option>
      ${options
        .map(
          ([key, text]) =>
            `<option value="${escapeHtml(key)}" ${key === selected ? 'selected' : ''}>${escapeHtml(text)}</option>`,
        )
        .join('')}
    </select>
  </label>`;
}

function periodHtml(filters) {
  return `<div class="forms-filter-partner agro-period-filter">
    <span>Período</span>
    ${rangeTriggerHtml('agro-delivery-period', filters)}
  </div>`;
}

/** Normaliza os filtros e devolve a barra de filtros e as entregas filtradas. */
export function deliveryFilterView(data, rawFilters) {
  const options = filterOptions(data);
  const filters = sanitize(rawFilters, options);
  const html = `
    ${select('partner', 'Local de entrega', 'Todos os locais', options.partner, filters.partner)}
    ${select('product', 'Produto', 'Todos os produtos', options.product, filters.product)}
    ${select('origin', 'Origem', 'Todas as origens', options.origin, filters.origin)}
    ${periodHtml(filters)}`;
  return { filters, html, deliveries: filterDeliveries(data, filters) };
}

export function readDeliveryFilters(root, current) {
  const next = { ...current };
  root.querySelectorAll('[data-delivery-filter]').forEach((input) => {
    next[input.dataset.deliveryFilter] = input.value;
  });
  return next;
}
