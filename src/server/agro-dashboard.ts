import { listCosts } from './agro-costs.js';
import { listDeliveries, listHarvests, listPlantingEstimates, listPlantings } from './agro-model.js';
import { forecastLinesForOpenPlanting, type HarvestEstimateLine } from './agro-rules.js';
import { type DatePeriod, inPeriod, periodFromMonth } from './date-period.js';
import { ensureAgroSchema } from './agro-schema.js';
import { many } from './db.js';
import { DEFAULT_COMPANY_ODOO_ID, listCompanies } from './forms-companies.js';

export type AgroDashBar = { label: string; value: number; unit?: string };
export type AgroDashSeries = { label: string; revenue: number; expense: number };
export type AgroDashboardPayload = Awaited<ReturnType<typeof agroDashboard>>;

/** Rótulo legível nos gráficos: sigla · nome quando ambos existem. */
function productLabel(name: string, sigla: string): string {
  const n = (name || '').trim();
  const s = (sigla || '').trim();
  if (s && n && s.toLowerCase() !== n.toLowerCase()) return `${s} · ${n}`;
  return (s || n || '—').trim() || '—';
}

function parseProductHeader(raw: string): { sigla: string; salesPrice: number } {
  try {
    const value = JSON.parse(raw || '{}') as Record<string, unknown>;
    const sigla = value.sigla == null ? '' : String(value.sigla).trim();
    const salesPrice = Number(String(value.sales_price ?? '').replace(',', '.')) || 0;
    return { sigla, salesPrice };
  } catch {
    return { sigla: '', salesPrice: 0 };
  }
}

/** Só metadados dos produtos usados nos plantios — evita varrer o catálogo inteiro (~250+). */
async function loadProductMeta(productIds: string[]) {
  const ids = [...new Set(productIds.map((id) => String(id || '').trim()).filter(Boolean))];
  const siglaByProductId = new Map<string, string>();
  const salesPriceByProductId = new Map<string, number>();
  if (!ids.length) return { siglaByProductId, salesPriceByProductId };

  const rows = await many<{ id: string; header_json: string }>(
    `SELECT id, header_json FROM forms_documents
     WHERE kind = 'product' AND id = ANY($1::text[])`,
    [ids],
  );
  for (const row of rows) {
    const header = parseProductHeader(row.header_json);
    siglaByProductId.set(row.id, header.sigla);
    salesPriceByProductId.set(row.id, header.salesPrice);
  }
  return { siglaByProductId, salesPriceByProductId };
}

function addMap(map: Map<string, number>, key: string, value: number) {
  map.set(key, (map.get(key) || 0) + value);
}

function barsFromMap(map: Map<string, number>, unit = ''): AgroDashBar[] {
  return [...map.entries()]
    .map(([label, value]) => ({ label, value: Math.round(value * 1000) / 1000, unit }))
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, 'pt-BR'));
}

function isActivePlanting(status: string): boolean {
  return status !== 'colhido';
}

type ForecastTimelineRow = {
  product: string;
  productId: string;
  date: string;
  qty: number;
  plantingId: string;
  harvestIndex: number;
  companyName: string;
  propertyName: string;
  plotName: string;
  unit: string;
  producerId: string;
  producerName: string;
  producerPhone: string;
};

type ForecastContact = {
  producerId: string;
  name: string;
  phone: string;
  products: string[];
  nextDate: string;
  properties: string[];
  qty: number;
};

/** Série do gráfico: eixo X = data, séries empilhadas por produto. */
function forecastByDateSeries(timeline: ForecastTimelineRow[]): {
  dates: string[];
  series: Array<{ product: string; values: number[] }>;
} {
  const dates = [...new Set(timeline.map((row) => row.date))].sort((a, b) => a.localeCompare(b));
  const products = [...new Set(timeline.map((row) => row.product))].sort((a, b) =>
    a.localeCompare(b, 'pt-BR'),
  );
  const series = products.map((product) => {
    const values = dates.map((date) => {
      const sum = timeline
        .filter((row) => row.date === date && row.product === product)
        .reduce((acc, row) => acc + Number(row.qty || 0), 0);
      return Math.round(sum * 1000) / 1000;
    });
    return { product, values };
  });
  return { dates, series };
}

function forecastContactsFromTimeline(timeline: ForecastTimelineRow[]): ForecastContact[] {
  const map = new Map<string, ForecastContact>();
  for (const row of timeline) {
    const name = (row.producerName || '').trim() || 'Sem produtor';
    const key = row.producerId || `name:${name.toLowerCase()}`;
    const current = map.get(key) || {
      producerId: row.producerId || '',
      name,
      phone: row.producerPhone || '',
      products: [],
      nextDate: row.date,
      properties: [],
      qty: 0,
    };
    if (row.producerPhone && !current.phone) current.phone = row.producerPhone;
    if (row.product && !current.products.includes(row.product)) current.products.push(row.product);
    if (row.propertyName && !current.properties.includes(row.propertyName)) {
      current.properties.push(row.propertyName);
    }
    if (row.date < current.nextDate) current.nextDate = row.date;
    current.qty += Number(row.qty || 0);
    map.set(key, current);
  }
  return [...map.values()]
    .map((item) => ({
      ...item,
      products: item.products.sort((a, b) => a.localeCompare(b, 'pt-BR')),
      properties: item.properties.sort((a, b) => a.localeCompare(b, 'pt-BR')),
      qty: Math.round(item.qty * 1000) / 1000,
    }))
    .sort(
      (a, b) =>
        a.nextDate.localeCompare(b.nextDate) || a.name.localeCompare(b.name, 'pt-BR'),
    );
}

/**
 * Dashboard do Agro.
 * Em Reciclarenda (empresa 1 / "Todas") consolida todas as empresas com plantio —
 * alinhado ao seletor "Todas Reciclarenda".
 */
export async function agroDashboard(
  companyId: string,
  period: DatePeriod,
  productId = '',
  producerId = '',
) {
  const activeId = String(companyId || '').trim() || DEFAULT_COMPANY_ODOO_ID;
  if (activeId === DEFAULT_COMPANY_ODOO_ID) {
    return agroDashboardConsolidated(period, productId, producerId);
  }
  return agroDashboardCompany(activeId, period, productId, producerId);
}

async function agroDashboardConsolidated(
  period: DatePeriod,
  productId = '',
  producerId = '',
) {
  await ensureAgroSchema();

  const rows = await many<{ company_odoo_id: string }>(
    `SELECT DISTINCT company_odoo_id FROM agro_plantings WHERE COALESCE(company_odoo_id, '') <> ''`,
  );
  const companyIds = rows.map((row) => row.company_odoo_id).filter((id) => id && id !== DEFAULT_COMPANY_ODOO_ID);
  // Inclui a própria Reciclarenda se tiver plantio local.
  if (rows.some((row) => row.company_odoo_id === DEFAULT_COMPANY_ODOO_ID)) {
    companyIds.unshift(DEFAULT_COMPANY_ODOO_ID);
  }
  if (!companyIds.length) {
    return agroDashboardCompany(DEFAULT_COMPANY_ODOO_ID, period, productId, producerId);
  }

  const parts = await Promise.all(
    companyIds.map((id) => agroDashboardCompany(id, period, productId, producerId)),
  );
  const first = parts[0];
  const summary = emptyAgroSummary();
  const forecastByProduct = new Map<string, number>();
  const plantingByProduct = new Map<string, number>();
  const harvestByProduct = new Map<string, number>();
  const deliveryByProduct = new Map<string, number>();
  const salesByProduct = new Map<string, number>();
  const stockByProduct = new Map<string, number>();
  const costsByArea = new Map<string, number>();
  const revenueByArea = new Map<string, number>();
  const expenseByArea = new Map<string, number>();
  const products = new Map<string, { id: string; name: string; sigla: string; label: string }>();
  const producers = new Map<string, { id: string; name: string }>();
  const timeline: ForecastTimelineRow[] = [];

  for (const dash of parts) {
    summary.plantedAreaHa += dash.summary.plantedAreaHa;
    summary.estimatedQty += dash.summary.estimatedQty;
    summary.harvestedQty += dash.summary.harvestedQty;
    summary.deliveredQty += dash.summary.deliveredQty;
    summary.soldValue += dash.summary.soldValue;
    summary.costs += dash.summary.costs;
    mergeBars(forecastByProduct, dash.forecast.byProduct);
    mergeBars(plantingByProduct, dash.plantingByProduct);
    mergeBars(harvestByProduct, dash.harvestByProduct);
    mergeBars(deliveryByProduct, dash.deliveryByProduct);
    mergeBars(salesByProduct, dash.salesByProduct);
    mergeBars(stockByProduct, dash.stockByProduct);
    mergeBars(costsByArea, dash.costsByArea);
    for (const row of dash.revenueExpenseByArea || []) {
      revenueByArea.set(row.label, (revenueByArea.get(row.label) || 0) + row.revenue);
      expenseByArea.set(row.label, (expenseByArea.get(row.label) || 0) + row.expense);
    }
    for (const product of dash.products || []) {
      if (!products.has(product.id)) products.set(product.id, product);
    }
    for (const producer of dash.producers || []) {
      if (!producers.has(producer.id)) producers.set(producer.id, producer);
    }
    timeline.push(...(dash.forecast.timeline || []));
  }

  const sortedTimeline = timeline.sort(
    (a, b) => a.date.localeCompare(b.date) || a.product.localeCompare(b.product),
  );
  const areaKeys = new Set([...revenueByArea.keys(), ...expenseByArea.keys()]);
  return {
    companyId: DEFAULT_COMPANY_ODOO_ID,
    scope: 'all' as const,
    period,
    productId: String(productId || '').trim(),
    producerId: String(producerId || '').trim(),
    products: [...products.values()].sort((a, b) => a.label.localeCompare(b.label, 'pt-BR')),
    producers: [...producers.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    summary: {
      plantedAreaHa: Math.round(summary.plantedAreaHa * 1000) / 1000,
      estimatedQty: Math.round(summary.estimatedQty * 1000) / 1000,
      harvestedQty: Math.round(summary.harvestedQty * 1000) / 1000,
      deliveredQty: Math.round(summary.deliveredQty * 1000) / 1000,
      soldValue: Math.round(summary.soldValue * 100) / 100,
      costs: Math.round(summary.costs * 100) / 100,
    },
    forecast: {
      byProduct: barsFromMap(forecastByProduct),
      byDate: forecastByDateSeries(sortedTimeline),
      timeline: sortedTimeline,
      contacts: forecastContactsFromTimeline(sortedTimeline),
      periodEmpty: parts.every((dash) => dash.forecast.periodEmpty),
      showingUpcoming: parts.some((dash) => dash.forecast.showingUpcoming) &&
        parts.every((dash) => dash.forecast.periodEmpty),
      provisional: parts.some((dash) => dash.forecast.provisional),
    },
    plantingByProduct: barsFromMap(plantingByProduct),
    harvestByProduct: barsFromMap(harvestByProduct),
    deliveryByProduct: barsFromMap(deliveryByProduct),
    salesByProduct: barsFromMap(salesByProduct, 'R$'),
    stockByProduct: barsFromMap(stockByProduct),
    costsByArea: barsFromMap(costsByArea, 'R$'),
    revenueExpenseByArea: [...areaKeys]
      .map((label) => ({
        label,
        revenue: Math.round((revenueByArea.get(label) || 0) * 100) / 100,
        expense: Math.round((expenseByArea.get(label) || 0) * 100) / 100,
      }))
      .sort((a, b) => b.revenue - a.revenue || a.label.localeCompare(b.label, 'pt-BR')),
  };
}

async function agroDashboardCompany(
  companyId: string,
  period: DatePeriod,
  productId = '',
  producerId = '',
) {
  await ensureAgroSchema();
  const now = new Date();
  const selectedProductId = String(productId || '').trim();
  const selectedProducerId = String(producerId || '').trim();

  const [plantings, harvests, deliveries, costs, estimates, companies, registeredProducers] =
    await Promise.all([
      listPlantings(companyId),
      listHarvests(companyId),
      listDeliveries(companyId),
      listCosts(companyId),
      listPlantingEstimates(companyId),
      listCompanies(),
      many<{ id: string; name: string }>(
        `SELECT id, name FROM agro_producers
         WHERE company_odoo_id = $1 AND active = 1
         ORDER BY name ASC`,
        [companyId],
      ),
    ]);
  const companyName = companies.find((c) => c.id === companyId)?.name || '';
  const { siglaByProductId, salesPriceByProductId } = await loadProductMeta(
    plantings.map((item) => item.productId),
  );

  const matchProduct = (id: string) => !selectedProductId || id === selectedProductId;
  const matchProducer = (id: string) => !selectedProducerId || id === selectedProducerId;

  const labelOf = (id: string, productName: string) =>
    productLabel(productName, siglaByProductId.get(id) || '');

  const plantingById = new Map(plantings.map((item) => [item.id, item]));

  /** Talhões com plantio da cultura/produtor filtrados (custos / receita por área). */
  const plotIdsForFilter = new Set(
    plantings
      .filter((item) => matchProduct(item.productId) && matchProducer(item.producerId))
      .map((item) => item.plotId)
      .filter(Boolean),
  );
  const matchPlot = (plotId: string) =>
    (!selectedProductId && !selectedProducerId) || (Boolean(plotId) && plotIdsForFilter.has(plotId));

  const avgPriceByProduct = new Map<string, { value: number; qty: number }>();
  for (const item of deliveries) {
    if (!inPeriod(item.deliveredOn, period)) continue;
    const planting = plantingById.get(item.plantingId);
    if (!matchProduct(planting?.productId || '') || !matchProducer(planting?.producerId || '')) continue;
    const key = item.productName || item.plantingId;
    const bucket = avgPriceByProduct.get(key) || { value: 0, qty: 0 };
    bucket.value += Number(item.totalValue || 0);
    bucket.qty += Number(item.quantity || 0);
    avgPriceByProduct.set(key, bucket);
  }

  function avgSalePrice(id: string, productName: string): number {
    const bucket = avgPriceByProduct.get(productName);
    if (bucket && bucket.qty > 0) return bucket.value / bucket.qty;
    return salesPriceByProductId.get(id) || 0;
  }

  const forecastByProduct = new Map<string, number>();
  const forecastTimeline: ForecastTimelineRow[] = [];
  const plantingByProduct = new Map<string, number>();
  const harvestByProduct = new Map<string, number>();
  const deliveryByProduct = new Map<string, number>();
  const salesByProduct = new Map<string, number>();
  const stockByProduct = new Map<string, number>();
  const costsByArea = new Map<string, number>();
  const revenueByArea = new Map<string, number>();
  const expenseByArea = new Map<string, number>();

  let plantedAreaHa = 0;
  let estimatedQty = 0;
  const productParams = await loadProductEstimateParams(
    companyId,
    plantings.map((item) => item.productId),
  );
  const storedByPlanting = new Map<string, typeof estimates>();
  for (const line of estimates) {
    const list = storedByPlanting.get(line.plantingId) || [];
    list.push(line);
    storedByPlanting.set(line.plantingId, list);
  }
  const resolvedByPlanting = new Map<string, { lines: HarvestEstimateLine[]; provisional: boolean }>();
  for (const item of plantings) {
    if (!isActivePlanting(item.status)) continue;
    const params = productParams.get(item.productId);
    resolvedByPlanting.set(
      item.id,
      forecastLinesForOpenPlanting({
        plantedOn: item.plantedOn,
        areaHa: Number(item.areaPlanned || 0),
        plantedQty: item.plantedQty,
        stored: (storedByPlanting.get(item.id) || []).map((line) => ({
          harvestIndex: line.harvestIndex,
          forecastOn: line.forecastOn,
          estimatedQty: line.estimatedQty,
          basis: line.basis,
        })),
        cycleDays: params?.cycleDays ?? null,
        yieldPerHa: params?.yieldPerHa ?? null,
        harvestCount: params?.harvestCount,
        harvestIntervalDays: params?.harvestIntervalDays,
        harvestCurve: params?.harvestCurve,
        curveIntensity: params?.curveIntensity,
      }),
    );
  }

  for (const item of plantings) {
    if (!matchProduct(item.productId) || !matchProducer(item.producerId)) continue;
    const label = labelOf(item.productId, item.productName);
    const plantingEstimate = (resolvedByPlanting.get(item.id)?.lines || []).reduce(
      (sum, line) => sum + Number(line.estimatedQty || 0),
      0,
    );

    if (isActivePlanting(item.status)) {
      plantedAreaHa += Number(item.areaPlanned || 0);
      estimatedQty += plantingEstimate;
    }

    if (inPeriod(item.plantedOn, period)) {
      const planted = Number(item.plantedQty ?? plantingEstimate ?? 0);
      if (planted > 0) addMap(plantingByProduct, label, planted);
    }
    const stock = Number(item.harvestedQty || 0) - Number(item.deliveredQty || 0);
    if (stock > 0.0001) addMap(stockByProduct, label, stock);
  }

  function pushForecastRow(row: ForecastTimelineRow) {
    if (!(row.qty > 0) || !row.date) return;
    addMap(forecastByProduct, row.product, row.qty);
    forecastTimeline.push(row);
  }

  // Estimativa: plantios em aberto. Com ciclo no produto, pela data prevista; senão, pela quantidade plantada.
  let provisionalForecast = false;
  for (const item of plantings) {
    if (!matchProduct(item.productId) || !matchProducer(item.producerId)) continue;
    const resolved = resolvedByPlanting.get(item.id);
    if (!resolved) continue;
    for (const line of resolved.lines) {
      if (!inPeriod(line.forecastOn, period)) continue;
      if (resolved.provisional) provisionalForecast = true;
      const stored = (storedByPlanting.get(item.id) || []).find((row) => row.harvestIndex === line.index);
      pushForecastRow({
        product: labelOf(item.productId, item.productName),
        productId: item.productId,
        date: line.forecastOn,
        qty: Number(line.estimatedQty || 0),
        plantingId: item.id,
        harvestIndex: line.index,
        companyName,
        propertyName: stored?.propertyName || item.propertyName,
        plotName: stored?.plotName || item.plotName,
        unit: stored?.unit || item.unit,
        producerId: stored?.producerId || item.producerId || '',
        producerName: stored?.producerName || item.producerName || '',
        producerPhone: stored?.producerPhone || '',
      });
    }
  }

  let harvestedQty = 0;
  for (const item of harvests) {
    if (!inPeriod(item.harvestedOn, period)) continue;
    const planting = plantingById.get(item.plantingId);
    if (!matchProduct(planting?.productId || '') || !matchProducer(planting?.producerId || '')) continue;
    const qty = Number(item.quantity || 0);
    harvestedQty += qty;
    const label = labelOf(planting?.productId || '', item.productName);
    addMap(harvestByProduct, label, qty);
    const area = item.plotName || planting?.plotName || 'Sem talhão';
    const price = avgSalePrice(planting?.productId || '', item.productName);
    addMap(revenueByArea, area, qty * price);
  }

  let deliveredQty = 0;
  let soldValue = 0;
  for (const item of deliveries) {
    if (!inPeriod(item.deliveredOn, period)) continue;
    const planting = plantingById.get(item.plantingId);
    if (!matchProduct(planting?.productId || '') || !matchProducer(planting?.producerId || '')) continue;
    const qty = Number(item.quantity || 0);
    const value = Number(item.totalValue || 0);
    deliveredQty += qty;
    soldValue += value;
    const label = labelOf(planting?.productId || '', item.productName);
    addMap(deliveryByProduct, label, qty);
    addMap(salesByProduct, label, value);
  }

  let productionCosts = 0;
  for (const item of costs) {
    if (!inPeriod(item.costOn, period)) continue;
    if (!matchPlot(item.plotId)) continue;
    const area = item.plotName || 'Sem talhão';
    const amount = item.totalValue != null ? item.totalValue : Number(item.quantity || 0);
    productionCosts += amount;
    addMap(costsByArea, area, amount);
    addMap(expenseByArea, area, amount);
  }

  const areaKeys = new Set([...revenueByArea.keys(), ...expenseByArea.keys()]);
  const revenueExpenseByArea: AgroDashSeries[] = [...areaKeys]
    .map((label) => ({
      label,
      revenue: Math.round((revenueByArea.get(label) || 0) * 100) / 100,
      expense: Math.round((expenseByArea.get(label) || 0) * 100) / 100,
    }))
    .sort((a, b) => b.revenue - a.revenue || a.label.localeCompare(b.label, 'pt-BR'));

  // Culturas: só as que têm plantio. Produtores: o cadastro inteiro da cooperativa.
  const productOptions = new Map<string, { id: string; name: string; sigla: string; label: string }>();
  const producerOptions = new Map<string, { id: string; name: string }>();
  for (const producer of registeredProducers) {
    if (!producer.id || producerOptions.has(producer.id)) continue;
    producerOptions.set(producer.id, {
      id: producer.id,
      name: producer.name || 'Produtor sem nome',
    });
  }
  for (const item of plantings) {
    if (item.productId && !productOptions.has(item.productId)) {
      productOptions.set(item.productId, {
        id: item.productId,
        name: item.productName,
        sigla: siglaByProductId.get(item.productId) || '',
        label: labelOf(item.productId, item.productName),
      });
    }
    if (item.producerId && !producerOptions.has(item.producerId)) {
      producerOptions.set(item.producerId, {
        id: item.producerId,
        name: item.producerName || 'Produtor sem nome',
      });
    }
  }

  // Se o mês filtrado não tem previsão, oferece as próximas colheitas ativas.
  let upcomingTimeline: ForecastTimelineRow[] = [];
  if (!forecastTimeline.length) {
    const today = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-');
    for (const item of plantings) {
      if (!matchProduct(item.productId) || !matchProducer(item.producerId)) continue;
      const resolved = resolvedByPlanting.get(item.id);
      if (!resolved) continue;
      for (const line of resolved.lines) {
        if (line.forecastOn < today) continue;
        if (resolved.provisional) provisionalForecast = true;
        const stored = (storedByPlanting.get(item.id) || []).find((row) => row.harvestIndex === line.index);
        const label = labelOf(item.productId, item.productName);
        addMap(forecastByProduct, label, Number(line.estimatedQty || 0));
        upcomingTimeline.push({
          product: label,
          productId: item.productId,
          date: line.forecastOn,
          qty: Number(line.estimatedQty || 0),
          plantingId: item.id,
          harvestIndex: line.index,
          companyName,
          propertyName: stored?.propertyName || item.propertyName,
          plotName: stored?.plotName || item.plotName,
          unit: stored?.unit || item.unit,
          producerId: stored?.producerId || item.producerId || '',
          producerName: stored?.producerName || item.producerName || '',
          producerPhone: stored?.producerPhone || '',
        });
      }
    }
    upcomingTimeline.sort((a, b) => a.date.localeCompare(b.date) || a.product.localeCompare(b.product, 'pt-BR'));
    upcomingTimeline = upcomingTimeline.slice(0, 40);
  }

  const timeline = (forecastTimeline.length ? forecastTimeline : upcomingTimeline).sort(
    (a, b) => a.date.localeCompare(b.date) || a.product.localeCompare(b.product),
  );
  const byDate = forecastByDateSeries(timeline);
  const contacts = forecastContactsFromTimeline(timeline);

  return {
    companyId,
    scope: 'entity' as const,
    period,
    productId: selectedProductId,
    producerId: selectedProducerId,
    products: [...productOptions.values()].sort((a, b) =>
      a.label.localeCompare(b.label, 'pt-BR'),
    ),
    producers: [...producerOptions.values()].sort((a, b) =>
      a.name.localeCompare(b.name, 'pt-BR'),
    ),
    summary: {
      plantedAreaHa: Math.round(plantedAreaHa * 1000) / 1000,
      estimatedQty: Math.round(estimatedQty * 1000) / 1000,
      harvestedQty: Math.round(harvestedQty * 1000) / 1000,
      deliveredQty: Math.round(deliveredQty * 1000) / 1000,
      soldValue: Math.round(soldValue * 100) / 100,
      costs: Math.round(productionCosts * 100) / 100,
    },
    forecast: {
      byProduct: barsFromMap(forecastByProduct),
      byDate,
      timeline,
      contacts,
      periodEmpty: !forecastTimeline.length,
      showingUpcoming: !forecastTimeline.length && timeline.length > 0,
      provisional: provisionalForecast,
    },
    plantingByProduct: barsFromMap(plantingByProduct),
    harvestByProduct: barsFromMap(harvestByProduct),
    deliveryByProduct: barsFromMap(deliveryByProduct),
    salesByProduct: barsFromMap(salesByProduct, 'R$'),
    stockByProduct: barsFromMap(stockByProduct),
    costsByArea: barsFromMap(costsByArea, 'R$'),
    revenueExpenseByArea,
  };
}

function mergeBars(target: Map<string, number>, bars: AgroDashBar[]) {
  for (const bar of bars) addMap(target, bar.label, Number(bar.value || 0));
}

function emptyAgroSummary() {
  return {
    plantedAreaHa: 0,
    estimatedQty: 0,
    harvestedQty: 0,
    deliveredQty: 0,
    soldValue: 0,
    costs: 0,
  };
}

/**
 * Agro no hub Recicla Renda: consolida todas as empresas com plantio,
 * ou filtra por companyOdooId quando o escopo é de uma entidade.
 */
export async function hubAgroDashboard(
  month: number,
  year: number,
  companyOdooId?: string,
): Promise<{
  period: { month: number; year: number };
  scope: 'all' | 'entity';
  summary: ReturnType<typeof emptyAgroSummary>;
  plantingByProduct: AgroDashBar[];
  harvestByProduct: AgroDashBar[];
  deliveryByProduct: AgroDashBar[];
  costsByArea: AgroDashBar[];
  byCompany: Array<{
    companyId: string;
    companyName: string;
    summary: ReturnType<typeof emptyAgroSummary>;
    plantingByProduct: AgroDashBar[];
    harvestByProduct: AgroDashBar[];
    deliveryByProduct: AgroDashBar[];
  }>;
}> {
  await ensureAgroSchema();
  const now = new Date();
  const periodMonth = month >= 0 && month <= 12 ? month : now.getMonth() + 1;
  const periodYear = year >= 2000 && year <= 2100 ? year : now.getFullYear();
  const period = periodFromMonth(periodMonth, periodYear);

  const companies = await listCompanies();
  const nameById = new Map(companies.map((item) => [item.id, item.name]));
  let companyIds: string[];
  if (companyOdooId) {
    companyIds = [companyOdooId];
  } else {
    const rows = await many<{ company_odoo_id: string }>(
      `SELECT DISTINCT company_odoo_id FROM agro_plantings WHERE COALESCE(company_odoo_id, '') <> ''`,
    );
    companyIds = rows.map((row) => row.company_odoo_id);
  }

  const summary = emptyAgroSummary();
  const plantingMap = new Map<string, number>();
  const harvestMap = new Map<string, number>();
  const deliveryMap = new Map<string, number>();
  const costsMap = new Map<string, number>();
  const byCompany: Array<{
    companyId: string;
    companyName: string;
    summary: ReturnType<typeof emptyAgroSummary>;
    plantingByProduct: AgroDashBar[];
    harvestByProduct: AgroDashBar[];
    deliveryByProduct: AgroDashBar[];
  }> = [];

  for (const companyId of companyIds) {
    const dash = await agroDashboardCompany(companyId, period);
    const companyName = nameById.get(companyId) || `Empresa ${companyId}`;
    summary.plantedAreaHa += dash.summary.plantedAreaHa;
    summary.estimatedQty += dash.summary.estimatedQty;
    summary.harvestedQty += dash.summary.harvestedQty;
    summary.deliveredQty += dash.summary.deliveredQty;
    summary.soldValue += dash.summary.soldValue;
    summary.costs += dash.summary.costs;
    mergeBars(plantingMap, dash.plantingByProduct);
    mergeBars(harvestMap, dash.harvestByProduct);
    mergeBars(deliveryMap, dash.deliveryByProduct);
    for (const bar of dash.costsByArea) {
      addMap(costsMap, `${shortCompanyName(companyName)} · ${bar.label}`, Number(bar.value || 0));
    }
    byCompany.push({
      companyId,
      companyName,
      summary: dash.summary,
      plantingByProduct: dash.plantingByProduct,
      harvestByProduct: dash.harvestByProduct,
      deliveryByProduct: dash.deliveryByProduct,
    });
  }

  byCompany.sort((a, b) => a.companyName.localeCompare(b.companyName, 'pt-BR'));

  return {
    period: { month: periodMonth, year: periodYear },
    scope: companyOdooId ? 'entity' : 'all',
    summary: {
      plantedAreaHa: Math.round(summary.plantedAreaHa * 1000) / 1000,
      estimatedQty: Math.round(summary.estimatedQty * 1000) / 1000,
      harvestedQty: Math.round(summary.harvestedQty * 1000) / 1000,
      deliveredQty: Math.round(summary.deliveredQty * 1000) / 1000,
      soldValue: Math.round(summary.soldValue * 100) / 100,
      costs: Math.round(summary.costs * 100) / 100,
    },
    plantingByProduct: barsFromMap(plantingMap),
    harvestByProduct: barsFromMap(harvestMap),
    deliveryByProduct: barsFromMap(deliveryMap),
    costsByArea: barsFromMap(costsMap, 'R$'),
    byCompany,
  };
}

async function loadProductEstimateParams(companyId: string, productIds: string[]) {
  const ids = [...new Set(productIds.map((id) => String(id || '').trim()).filter(Boolean))];
  const map = new Map<
    string,
    {
      cycleDays: number | null;
      yieldPerHa: number | null;
      harvestCount: number | null;
      harvestIntervalDays: number | null;
      harvestCurve: string | null;
      curveIntensity: number | null;
    }
  >();
  if (!ids.length) return map;
  const rows = await many<{ id: string; header_json: string }>(
    `SELECT id, header_json FROM forms_documents
     WHERE kind = 'product' AND id = ANY($1::text[])
       AND COALESCE(NULLIF(company_odoo_id, ''), '1') = $2`,
    [ids, companyId],
  );
  for (const row of rows) {
    let header: Record<string, unknown> = {};
    try {
      header = JSON.parse(row.header_json || '{}') as Record<string, unknown>;
    } catch {
      header = {};
    }
    const numberOrNull = (value: unknown) => {
      const parsed = Number(String(value ?? '').replace(',', '.'));
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    };
    map.set(row.id, {
      cycleDays: numberOrNull(header.cycle_days),
      yieldPerHa: numberOrNull(header.yield_per_ha),
      harvestCount: numberOrNull(header.harvest_count),
      harvestIntervalDays: numberOrNull(header.harvest_interval_days) ?? 0,
      harvestCurve: String(header.harvest_curve || 'Uniforme'),
      curveIntensity: numberOrNull(header.curve_intensity) ?? 0,
    });
  }
  return map;
}

function shortCompanyName(name: string): string {
  const text = String(name || '').trim();
  if (/coara/i.test(text)) return 'COARA';
  if (/recicla/i.test(text)) return 'Reciclarenda';
  const dash = text.split(' - ')[0]?.trim();
  return (dash || text).slice(0, 28);
}
