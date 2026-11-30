/**
 * Contrato dos menus RSU de bag/fardo no WhatsApp e nos seeds.
 * Novas entidades devem clonar estes IDs (Cooper Região) para manter o mesmo formato.
 *
 * Ordem no submenu Vértice RSU (por kind):
 *   purchase → product → production → sale
 *
 * Produção traz dois padrões (com bags e sem bags), na ordem abaixo.
 */
export const RSU_BAG_SEPARATION_PRESET_ID = 'b5d0f0a5-debb-42ba-95c1-19ff98512e9b';
export const RSU_FARDO_CONVERTER_PRESET_ID = '31311bee-7ac5-449a-9256-1c9eaa7bbe23';
export const RSU_FARDO_ENTREGA_PRESET_ID = 'f8bd1880-bbeb-463f-9b99-e899a3c1bc9d';
export const RSU_FARDO_VENDA_PRESET_ID = '1ab0b03a-00f0-4ccc-bb75-e47d6de97fa3';
export const RSU_RECEBIMENTO_PRESET_ID = '6e39af20-ffa4-4648-9626-0c4c048d2fdb';

export const RSU_FARDO_MENU_NAMES = {
  converter: 'Converter BAGS para Fardos',
  entrega: 'Entrega de Fardos',
  venda: 'Venda de Fardos',
  separacao: 'Separação de Bags',
  recebimento: 'Recebimento de Materiais',
} as const;

/**
 * Fontes canônicas para seed de entidades RSU.
 * Manter esta ordem: Separação → Converter → Entrega → Venda → Recebimento.
 * (A ordem no menu do Bot ainda segue KIND_ORDER; esta lista é só o pacote a clonar.)
 */
export const RSU_SOURCE_PRESET_IDS = [
  RSU_BAG_SEPARATION_PRESET_ID,
  RSU_FARDO_CONVERTER_PRESET_ID,
  RSU_FARDO_ENTREGA_PRESET_ID,
  RSU_FARDO_VENDA_PRESET_ID,
  RSU_RECEBIMENTO_PRESET_ID,
] as const;

const NAME_BY_SOURCE_ID: Record<string, string> = {
  [RSU_BAG_SEPARATION_PRESET_ID]: RSU_FARDO_MENU_NAMES.separacao,
  [RSU_FARDO_CONVERTER_PRESET_ID]: RSU_FARDO_MENU_NAMES.converter,
  [RSU_FARDO_ENTREGA_PRESET_ID]: RSU_FARDO_MENU_NAMES.entrega,
  [RSU_FARDO_VENDA_PRESET_ID]: RSU_FARDO_MENU_NAMES.venda,
  [RSU_RECEBIMENTO_PRESET_ID]: RSU_FARDO_MENU_NAMES.recebimento,
};

/** Nome canônico do padrão no menu — seeds devem usar isto ao clonar. */
export function canonicalRsuPresetName(sourceId: string, fallback = ''): string {
  return NAME_BY_SOURCE_ID[String(sourceId || '')] || String(fallback || '').trim();
}

/** Prévia do menu numerado (admin) — espelha o pacote RSU bag/fardo. */
export function rsuFardoMenuPreviewLines(options: { attendant?: boolean } = {}): string[] {
  const lines = [
    `1) ${RSU_FARDO_MENU_NAMES.separacao}`,
    `2) ${RSU_FARDO_MENU_NAMES.converter}`,
    `3) ${RSU_FARDO_MENU_NAMES.entrega}`,
    `4) ${RSU_FARDO_MENU_NAMES.venda}`,
  ];
  if (options.attendant) lines.push('5) Falar com um atendente');
  return lines;
}
