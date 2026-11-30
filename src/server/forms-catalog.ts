import { randomUUID } from 'node:crypto';
import { many, one, run } from './db.js';
import {
  getActiveCompany,
  getActiveCompanyId,
  SHARED_COMPANY_ODOO_ID,
  sqlPartnerVisibleInCompany,
} from './forms-companies.js';
import { emptyHeader } from './forms-fields.js';
import { partnerNameKey } from './forms-name-key.js';
import { listOdooRefsGrouped, type OdooRefItem, type OdooRefType } from './forms-odoo-refs.js';
import { odooLabelPt } from './odoo-pt.js';
import type { FormDocument } from './forms.js';

/** Impostos visíveis para a empresa ativa (company_id + país fiscal), como no Odoo. */
function filterTaxesForCompany(
  taxes: OdooRefItem[],
  companyId: string,
  countryId: string,
): OdooRefItem[] {
  return taxes.filter((tax) => {
    const taxCompany = String(tax.meta.company_id || '');
    const taxCountry = String(tax.meta.country_id || '');
    const companyOk = !taxCompany || taxCompany === companyId;
    const countryOk = !taxCountry || !countryId || taxCountry === countryId;
    return companyOk && countryOk;
  });
}

export type CatalogProduct = {
  id: string;
  name: string;
  sigla?: string;
  category: string;
  sales_price: string;
  cost: string;
  uom: string;
  internal_ref: string;
  qty_on_hand: string;
  /** Peso médio de 1 unidade em kg (ex.: Bag). */
  weight?: string;
  /** Dias do plantio até a 1ª colheita (Vertice Agro). */
  cycle_days?: string;
  /** Produtividade estimada por hectare (Vertice Agro). */
  yield_per_ha?: string;
  harvest_count?: string;
  harvest_interval_days?: string;
  harvest_curve?: string;
  curve_intensity?: string;
  cycles_per_year?: string;
  plants_per_area?: string;
};

export type CatalogPartner = {
  id: string;
  name: string;
  is_customer: boolean;
  is_vendor: boolean;
  odoo_id?: string;
};

function nameKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function parseHeader(raw: string): Record<string, string> {
  try {
    const value = JSON.parse(raw || '{}') as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [key, item] of Object.entries(value || {})) {
      out[key] = item == null ? '' : String(item);
    }
    return out;
  } catch {
    return {};
  }
}

export async function listCatalogProducts(): Promise<CatalogProduct[]> {
  const companyId = getActiveCompanyId();
  const rows = await many<{ id: string; header_json: string }>(
    `SELECT id, header_json FROM forms_documents
     WHERE kind = 'product' AND COALESCE(NULLIF(company_odoo_id, ''), '1') = $1
     ORDER BY updated_at DESC`,
    [companyId],
  );
  const products: CatalogProduct[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const header = parseHeader(row.header_json);
    const name = header.name?.trim();
    if (!name) continue;
    const key = nameKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    products.push({
      id: row.id,
      name,
      sigla: header.sigla || '',
      category: header.category || '',
      sales_price: header.sales_price || '',
      cost: header.cost || '',
      uom: header.uom || '',
      internal_ref: header.internal_ref || '',
      qty_on_hand: header.qty_on_hand || '',
      weight: header.weight || '',
    });
  }
  return products.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

export async function listCatalogPartners(): Promise<CatalogPartner[]> {
  const companyId = getActiveCompanyId();
  const rows = await many<{
    id: string;
    name: string;
    is_customer: number;
    is_vendor: number;
    odoo_id: string;
    company_odoo_id: string;
  }>(
    `SELECT id, name, is_customer, is_vendor, COALESCE(odoo_id, '') AS odoo_id,
            COALESCE(company_odoo_id, '') AS company_odoo_id
     FROM forms_partners
     WHERE ${sqlPartnerVisibleInCompany('$1')}
     ORDER BY name ASC`,
    [companyId],
  );
  return rows.map((row) => {
    const owned = row.company_odoo_id === companyId;
    // Fornecedor só aparece na empresa dona (não nos compartilhados company_id vazio).
    const isVendor = Number(row.is_vendor) === 1 && owned;
    const isCustomer =
      Number(row.is_customer) === 1 &&
      (owned || row.company_odoo_id === SHARED_COMPANY_ODOO_ID);
    return {
      id: row.id,
      name: row.name,
      is_customer: isCustomer,
      is_vendor: isVendor,
      odoo_id: row.odoo_id || '',
    };
  }).filter((row) => row.is_customer || row.is_vendor);
}

export async function getFormsCatalog(options: { backfill?: boolean } = {}): Promise<{
  products: CatalogProduct[];
  partners: CatalogPartner[];
  refs: Record<OdooRefType, OdooRefItem[]>;
  bagMaterials: Array<{ code: string; name: string; category: string }>;
  activeCompanyId: string;
  activeCountryId: string;
}> {
  // Backfill é caro (N writes). Só sob demanda — o pull Odoo já alimenta o catálogo.
  if (options.backfill) await backfillSharedCatalog();
  const companyId = getActiveCompanyId();
  const [products, partners, refs, company] = await Promise.all([
    listCatalogProducts(),
    listCatalogPartners(),
    listOdooRefsGrouped(),
    getActiveCompany(),
  ]);
  const countryId = company?.country_odoo_id || '';
  refs.tax = filterTaxesForCompany(refs.tax, companyId, countryId);
  // Exibe cadastros auxiliares padrão do Odoo em português (Units → Unidades, etc.).
  for (const key of ['category', 'uom'] as const) {
    refs[key] = (refs[key] || []).map((item) => ({
      ...item,
      name: odooLabelPt(item.name),
      meta: {
        ...item.meta,
        ...(item.meta?.short_name ? { short_name: odooLabelPt(item.meta.short_name) } : {}),
      },
    }));
  }
  const productsPt = products.map((item) => ({
    ...item,
    uom: odooLabelPt(item.uom),
    category: odooLabelPt(item.category),
  }));
  const { materialsForCompany } = await import('./bag-materials.js');
  const bagMaterials = materialsForCompany(Number(companyId || 0) || 0).map((item) => ({
    code: item.code,
    name: item.name,
    category: item.category,
  }));
  return {
    products: productsPt,
    partners,
    refs,
    bagMaterials,
    activeCompanyId: companyId,
    activeCountryId: countryId,
  };
}

/** Garante que clientes/fornecedores/produtos já salvos entrem no catálogo. */
async function backfillSharedCatalog(): Promise<void> {
  const companyId = getActiveCompanyId();
  const docs = await many<{ id: string; kind: string; header_json: string }>(
    `SELECT id, kind, header_json FROM forms_documents
     WHERE kind IN ('sale', 'purchase')
       AND COALESCE(NULLIF(company_odoo_id, ''), '1') = $1`,
    [companyId],
  );
  if (!docs.length) return;
  const lines = await many<{ document_id: string; line_json: string }>(
    `SELECT document_id, line_json FROM forms_document_lines
     WHERE document_id = ANY($1::text[])`,
    [docs.map((doc) => doc.id)],
  );
  for (const doc of docs) {
    const header = parseHeader(doc.header_json);
    if (doc.kind === 'sale') await upsertPartner(header.customer || '', 'customer');
    if (doc.kind === 'purchase') await upsertPartner(header.vendor || '', 'vendor');
  }
  for (const line of lines) {
    const values = parseHeader(line.line_json);
    const productName = values.product || '';
    if (!productName.trim()) continue;
    const parent = docs.find((doc) => doc.id === line.document_id);
    await ensureProductByName(productName, {
      sales_price: parent?.kind === 'sale' ? values.unit_price || '' : '',
      cost: parent?.kind === 'purchase' ? values.unit_price || '' : '',
    });
  }
}

export async function upsertPartner(
  name: string,
  role: 'customer' | 'vendor',
  companyOdooId = '',
): Promise<CatalogPartner | null> {
  const clean = name.trim();
  if (!clean) return null;
  const key = partnerNameKey(clean);
  const companyId = String(companyOdooId || '').trim() || getActiveCompanyId();
  // Fornecedor: só na empresa. Cliente: empresa + compartilhados.
  const scope =
    role === 'vendor'
      ? 'company_odoo_id = $2'
      : sqlPartnerVisibleInCompany('$2');
  const existing = await one<{
    id: string;
    name: string;
    is_customer: number;
    is_vendor: number;
  }>(
    `SELECT id, name, is_customer, is_vendor FROM forms_partners
     WHERE name_key = $1 AND ${scope}
     ORDER BY CASE WHEN company_odoo_id = $2 THEN 0 ELSE 1 END
     LIMIT 1`,
    [key, companyId],
  );

  if (existing) {
    const isCustomer = role === 'customer' ? 1 : Number(existing.is_customer);
    const isVendor = role === 'vendor' ? 1 : Number(existing.is_vendor);
    await run(
      `UPDATE forms_partners
       SET name = $2, is_customer = $3, is_vendor = $4, updated_at = NOW()
       WHERE id = $1`,
      [existing.id, clean, isCustomer, isVendor],
    );
    return {
      id: existing.id,
      name: clean,
      is_customer: isCustomer === 1,
      is_vendor: isVendor === 1,
    };
  }

  const id = randomUUID();
  await run(
    `INSERT INTO forms_partners(id, name, name_key, is_customer, is_vendor, company_odoo_id, created_at, updated_at)
     VALUES($1, $2, $3, $4, $5, $6, NOW(), NOW())`,
    [id, clean, key, role === 'customer' ? 1 : 0, role === 'vendor' ? 1 : 0, companyId],
  );
  return {
    id,
    name: clean,
    is_customer: role === 'customer',
    is_vendor: role === 'vendor',
  };
}

export async function ensureProductByName(
  name: string,
  hints: Partial<CatalogProduct> = {},
  companyOdooId = '',
): Promise<CatalogProduct | null> {
  const clean = name.trim();
  if (!clean) return null;
  const key = nameKey(clean);
  const companyId = String(companyOdooId || '').trim() || getActiveCompanyId();
  const existing = await one<{ id: string; header_json: string }>(
    `SELECT id, header_json FROM forms_documents
     WHERE kind = 'product'
       AND COALESCE(NULLIF(company_odoo_id, ''), '1') = $1
       AND lower(trim(both FROM COALESCE(header_json::json->>'name', ''))) = $2
     LIMIT 1`,
    [companyId, key],
  );
  if (existing) {
    const header = parseHeader(existing.header_json);
    return {
      id: existing.id,
      name: header.name || clean,
      category: header.category || '',
      sales_price: header.sales_price || '',
      cost: header.cost || '',
      uom: header.uom || '',
      internal_ref: header.internal_ref || '',
      qty_on_hand: header.qty_on_hand || '',
    };
  }

  const id = randomUUID();
  const header = emptyHeader('product');
  header.name = clean;
  header.company_odoo_id = companyId;
  if (hints.category) header.category = hints.category;
  if (hints.sales_price) header.sales_price = hints.sales_price;
  if (hints.cost) header.cost = hints.cost;
  if (hints.uom) header.uom = hints.uom;
  if (hints.internal_ref) header.internal_ref = hints.internal_ref;
  const now = new Date().toISOString();
  await run(
    `INSERT INTO forms_documents(id, kind, title, status, header_json, company_odoo_id, created_at, updated_at)
     VALUES($1, 'product', $2, 'draft', $3, $4, $5, $5)`,
    [id, clean, JSON.stringify(header), companyId, now],
  );
  return {
    id,
    name: clean,
    category: header.category || '',
    sales_price: header.sales_price || '',
    cost: header.cost || '',
    uom: header.uom || '',
    internal_ref: header.internal_ref || '',
    qty_on_hand: header.qty_on_hand || '',
  };
}

/** Propaga vínculos compartilhados após salvar um documento. */
export async function syncSharedCatalog(doc: FormDocument): Promise<void> {
  // Empresa do próprio documento — não a “ativa” do painel (o bot roda fora de requisição do painel).
  const companyId = doc.company_odoo_id;
  if (doc.kind === 'sale') {
    await upsertPartner(doc.header.customer || '', 'customer', companyId);
    for (const line of doc.lines) {
      const productName = line.values.product || '';
      if (!productName.trim()) continue;
      await ensureProductByName(
        productName,
        { sales_price: line.values.unit_price || '' },
        companyId,
      );
    }
    return;
  }

  if (doc.kind === 'purchase') {
    await upsertPartner(doc.header.vendor || '', 'vendor', companyId);
    for (const line of doc.lines) {
      const productName = line.values.product || '';
      if (!productName.trim()) continue;
      await ensureProductByName(productName, { cost: line.values.unit_price || '' }, companyId);
    }
    return;
  }

  if (doc.kind === 'production') {
    if (String(doc.header.bag_type || '').trim()) return;
    const names = [doc.header.input_product || '', ...doc.lines.map((line) => line.values.product || '')];
    for (const name of names) {
      if (name.trim()) await ensureProductByName(name, {}, companyId);
    }
    return;
  }

  if (doc.kind === 'product') {
    // Produto no inventário já é a fonte do catálogo (listCatalogProducts).
    // Se veio de linha de venda/compra com mesmo nome, só o registro de inventário importa.
  }
}
