import { many, one } from './db.js';
import { fold } from './agro-match.js';
import { plotLabel } from './agro-resolve.js';

export type ScopedPlot = { id: string; code: string; name: string; label: string };
export type ScopedProperty = { id: string; name: string; plots: ScopedPlot[] };

export type ProducerScope = {
  producerId: string;
  producerName: string;
  properties: ScopedProperty[];
};

/** Uma propriedade só: o Bot já sabe o sítio e não precisa perguntar. */
export function uniqueScopedProperty(scope: ProducerScope | null): ScopedProperty | undefined {
  return scope?.properties.length === 1 ? scope.properties[0] : undefined;
}

export function agroPlaceLabel(scope: ProducerScope | null): string {
  if (!scope?.properties.length) return '';
  return scope.properties.map((item) => item.name).filter(Boolean).join(' / ');
}

/** Nome exato, ou o único nome que contém o texto. Vazio com uma propriedade usa essa. */
export function matchScopedProperty(properties: ScopedProperty[], raw: string): ScopedProperty | undefined {
  const needle = fold(raw);
  if (!needle) return properties.length === 1 ? properties[0] : undefined;
  const exact = properties.filter((item) => fold(item.name) === needle);
  if (exact.length === 1) return exact[0];
  const partial = properties.filter((item) => {
    const name = fold(item.name);
    return name.includes(needle) || needle.includes(name);
  });
  return partial.length === 1 ? partial[0] : undefined;
}

/** Talhão só entre as propriedades deste produtor. */
export function matchScopedPlot(
  properties: ScopedProperty[],
  raw: string,
  propertyId = '',
): { plot: ScopedPlot; property: ScopedProperty } | undefined {
  const needle = fold(raw);
  if (!needle) return undefined;
  const pool = propertyId ? properties.filter((item) => item.id === propertyId) : properties;
  const hits: { plot: ScopedPlot; property: ScopedProperty }[] = [];
  for (const property of pool) {
    for (const plot of property.plots) {
      const keys = [plot.code, plot.name, plot.label].map((item) => fold(item)).filter(Boolean);
      if (keys.some((key) => key === needle)) hits.push({ plot, property });
    }
  }
  return hits.length === 1 ? hits[0] : undefined;
}

export async function producerScopeForContactId(contactId: string): Promise<ProducerScope | null> {
  const id = String(contactId || '').trim();
  if (!id) return null;
  const producer = await one<{ company_odoo_id: string }>(
    `SELECT company_odoo_id FROM agro_producers
     WHERE contact_id = $1 AND active = 1
     LIMIT 1`,
    [id],
  );
  if (!producer?.company_odoo_id) return null;
  return producerScopeForContact(producer.company_odoo_id, id);
}

export async function producerScopeForContact(
  companyId: string,
  contactId: string,
): Promise<ProducerScope | null> {
  const id = String(contactId || '').trim();
  if (!id) return null;
  const producer = await one<{ id: string; name: string }>(
    `SELECT id, name FROM agro_producers
     WHERE company_odoo_id = $1 AND contact_id = $2 AND active = 1
     LIMIT 1`,
    [companyId, id],
  );
  if (!producer) return null;
  const properties = await many<{ id: string; name: string }>(
    `SELECT id, name FROM agro_properties
     WHERE company_odoo_id = $1 AND producer_id = $2 AND active = 1
     ORDER BY name ASC`,
    [companyId, producer.id],
  );
  const propertyIds = properties.map((item) => item.id);
  const plots = propertyIds.length
    ? await many<{ id: string; property_id: string; code: string; name: string }>(
        `SELECT id, property_id, COALESCE(code, '') AS code, name
         FROM agro_plots
         WHERE active = 1 AND property_id = ANY($1::text[])`,
        [propertyIds],
      )
    : [];
  return {
    producerId: producer.id,
    producerName: producer.name,
    properties: properties.map((property) => ({
      id: property.id,
      name: property.name,
      plots: plots
        .filter((plot) => plot.property_id === property.id)
        .map((plot) => ({
          id: plot.id,
          code: plot.code || '',
          name: plot.name,
          label: plotLabel(plot.code, plot.name),
        })),
    })),
  };
}
