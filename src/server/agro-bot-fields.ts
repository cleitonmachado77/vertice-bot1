/** Perguntas do Vertice Bot para o Agro. O padrão escolhe quais campos aparecem. */

export const AGRO_BOT_KINDS = ['agro_plantio', 'agro_colheita', 'agro_entrega', 'agro_custo'] as const;
export type AgroBotKind = (typeof AGRO_BOT_KINDS)[number];

export const AGRO_BOT_LABELS: Record<AgroBotKind, string> = {
  agro_plantio: 'Plantio',
  agro_colheita: 'Colheita',
  agro_entrega: 'Entrega',
  agro_custo: 'Custos',
};

export type AgroBotField = {
  key: string;
  label: string;
  required?: boolean;
  body: string;
  /** Lista do espelho do Odoo. O valor padrão é um cadastro, não um texto livre. */
  catalog?: 'producer' | 'product' | 'buyer';
  /** Este valor é gravado no Odoo. */
  odoo?: boolean;
};

export const AGRO_BOT_FIELDS: Record<AgroBotKind, AgroBotField[]> = {
  agro_plantio: [
    { key: 'propertyName', label: 'Propriedade', required: true, odoo: true, body: 'Qual é a propriedade?' },
    { key: 'producerName', label: 'Fornecedor (produtor)', catalog: 'producer', odoo: true, body: 'Qual é o fornecedor (produtor)?' },
    {
      key: 'plantedOn',
      label: 'Data do plantio',
      required: true,
      body: 'Qual a data do plantio?',
    },
    {
      key: 'productName',
      label: 'Produto (sigla)',
      required: true,
      catalog: 'product',
      odoo: true,
      body: 'Qual o produto?',
    },
    { key: 'unit', label: 'Unidade', odoo: true, body: 'Qual a unidade do produto?' },
    {
key: 'plantedQty',
      label: 'Quantidade plantada',
      required: true,
      body: 'Qual a quantidade plantada?',
    },
    {
      key: 'areaPlanned',
      label: 'Área plantada (ha)',
      required: true,
      body: 'Qual a área plantada em hectares?',
    },
    {
      key: 'plotName',
      label: 'Área (talhão)',
      required: true,
      odoo: true,
      body: 'Qual o código do talhão?',
    },
    { key: 'notes', label: 'Observações', body: 'Alguma observação?' },
  ],
  agro_colheita: [
    {
      key: 'harvestedOn',
      label: 'Data',
      required: true,
      body: 'Qual a data da colheita?',
    },
    {
      key: 'productName',
      label: 'Produto (sigla)',
      required: true,
      catalog: 'product',
      body: 'Qual o produto colhido?',
    },
    {
      key: 'quantity',
      label: 'Quantidade',
      required: true,
      odoo: true,
      body: 'Qual a quantidade colhida?',
    },
    {
      key: 'areaHarvested',
      label: 'Área colhida (ha)',
      body: 'Qual a área colhida em hectares?',
    },
    {
      key: 'plotName',
      label: 'Área (talhão)',
      required: true,
      body: 'Qual o código do talhão?',
    },
    {
      key: 'close',
      label: 'Status (Aberta/Fechada)',
      body: 'A colheita fica Aberta ou Fechada?',
    },
    { key: 'notes', label: 'Observações', body: 'Alguma observação?' },
  ],
  agro_entrega: [
    {
      key: 'deliveredOn',
      label: 'Data',
      required: true,
      body: 'Qual a data da entrega?',
    },
    {
      key: 'productName',
      label: 'Produto (sigla)',
      required: true,
      catalog: 'product',
      body: 'Qual o produto entregue?',
    },
    {
      key: 'quantity',
      label: 'Quantidade',
      required: true,
      odoo: true,
      body: 'Qual a quantidade entregue?',
    },
    {
      key: 'partnerName',
      label: 'Local de entrega',
      required: true,
      catalog: 'buyer',
      odoo: true,
      body: 'Qual o local de entrega?',
    },
    {
      key: 'plotName',
      label: 'Área (talhão)',
      body: 'Qual a área de origem?',
    },
    {
      key: 'document',
      label: 'Documento (NF / romaneio)',
      body: 'Qual o documento da entrega?',
    },
    { key: 'notes', label: 'Observações', body: 'Alguma observação?' },
  ],
  agro_custo: [
    {
      key: 'costOn',
      label: 'Data',
      required: true,
      body: 'Qual a data do custo?',
    },
    {
      key: 'name',
      label: 'Nome do custo',
      required: true,
      body: 'Qual o nome do custo?',
    },
    {
      key: 'quantity',
      label: 'Quantidade / valor',
      required: true,
      body: 'Qual a quantidade ou valor do custo?',
    },
    {
      key: 'plotName',
      label: 'Área (talhão)',
      required: true,
      body: 'Qual o código do talhão?',
    },
    { key: 'notes', label: 'Observações', body: 'Alguma observação?' },
  ],
};

export const AGRO_BOT_CONFIRM = '__confirm__';

/** Durante o registro Agro. Sem “número da opção”, para o talhão e a quantidade continuarem sendo resposta. */
export const AGRO_CONTINUE_HINT = 'Pode responder em partes. Digite menu para voltar às opções.';

export function isAgroBotKind(value: string): value is AgroBotKind {
  return (AGRO_BOT_KINDS as readonly string[]).includes(value);
}

export function agroBotFields(kind: string): AgroBotField[] {
  return isAgroBotKind(kind) ? AGRO_BOT_FIELDS[kind] : [];
}

export function isAgroBotField(kind: string, key: string): boolean {
  if (key === AGRO_BOT_CONFIRM) return true;
  return agroBotFields(kind).some((field) => field.key === key);
}

export function agroTabKind(tab: string): AgroBotKind {
  if (tab === 'colheita' || tab === 'agro_colheita') return 'agro_colheita';
  if (tab === 'entrega' || tab === 'agro_entrega') return 'agro_entrega';
  if (tab === 'custos' || tab === 'custo' || tab === 'agro_custo') return 'agro_custo';
  return 'agro_plantio';
}

const DATE_FIELDS = new Set(['plantedOn', 'harvestedOn', 'deliveredOn', 'costOn']);

export function isAgroDateField(field: string): boolean {
  return DATE_FIELDS.has(field);
}

function isoDateIfReal(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return '';
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return '';
  }
  return iso;
}

function brDateToIso(day: string, month: string, yearRaw: string): string {
  const year = yearRaw.length === 2 ? `20${yearRaw}` : yearRaw;
  return isoDateIfReal(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`);
}

/** “hoje”, “12/11/2026”, “17 12 2026”, “1 12 12 2026” ou AAAA-MM-DD. */
export function agroAnswerDate(value: string, today: string): string {
  const original = String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const originalSpaced = /^(\d{1,2})\s+(\d{1,2})\s+(\d{2}|\d{4})$/.exec(original);
  if (originalSpaced) return brDateToIso(originalSpaced[1], originalSpaced[2], originalSpaced[3]);
  const stripped = stripAgroOptionPrefix(value) || String(value || '').trim();
  const trimmed = stripped.trim().toLowerCase();
  if (!trimmed || trimmed === 'hoje') return today;
  const spaced = trimmed.replace(/\s+/g, ' ');
  const brSpaced = /^(\d{1,2})\s+(\d{1,2})\s+(\d{2}|\d{4})$/.exec(spaced);
  if (brSpaced) return brDateToIso(brSpaced[1], brSpaced[2], brSpaced[3]);
  const raw = spaced.replace(/\s+/g, '');
  const br = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(raw);
  if (br) return brDateToIso(br[1], br[2], br[3]);
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return isoDateIfReal(raw.slice(0, 10));
  return '';
}

export function agroDateIsValid(value: string, today: string): boolean {
  return Boolean(agroAnswerDate(value, today));
}

/** Área falada em m², ha ou “metros” vira hectare. “600 metros linear” não é área. */
export function agroAnswerAreaHa(value: string): string {
  const raw = String(value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
  if (!raw || /linear/.test(raw)) return '';
  const ha = /^(\d+(?:[.,]\d+)?)\s*(ha|hectares?)$/.exec(raw);
  if (ha) return String(Number(ha[1].replace(',', '.')));
  const m2 = /^(\d+(?:[.,]\d+)?)\s*(m2|m²|metros?\s*quadrados?|mts?\s*quadrados?|metros?|mts?)$/.exec(raw);
  if (!m2) return '';
  const meters = Number(m2[1].replace(',', '.'));
  if (!Number.isFinite(meters) || meters <= 0) return '';
  return String(Math.round((meters / 10000) * 10000) / 10000);
}

export function looksLikeAgroAreaMeasure(value: string): boolean {
  return Boolean(agroAnswerAreaHa(value));
}

/** Tira “1)” / “2 ” do começo quando o produtor responde a lista numerada. */
export function stripAgroOptionPrefix(value: string): string {
  return String(value || '')
    .trim()
    .replace(/^\d{1,2}\s*[).:\-]\s*/, '')
    .replace(/^[1-9]\s+(?=\d)/, '')
    .trim();
}

export function agroAnswerQuantity(value: string): string {
  const raw = stripAgroOptionPrefix(value);
  const withUnit = /(\d+(?:[.,]\d+)?)\s*(mudas?|unidades?|un|kg|quilos?|cx|caixas?|maco?s?)/i.exec(raw);
  if (withUnit) return withUnit[1].replace(',', '.');
  const only = /^(\d+(?:[.,]\d+)?)$/.exec(raw.replace(/\s+/g, ''));
  if (only) return only[1].replace(',', '.');
  const first = /(\d+(?:[.,]\d+)?)/.exec(raw);
  return first ? first[1].replace(',', '.') : '';
}

export function agroAnswerYes(value: string): boolean {
  const raw = String(value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
  return raw === 'sim' || raw === 's' || raw === '1' || raw === 'encerrar';
}
