import { findBagMaterial } from './bag-materials.js';

function fold(value: string): string {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ç/g, 'c')
    .trim();
}

function extractBracketCode(product: string): string {
  const match = /^\[([A-Za-z0-9]{2,4})\]/.exec(String(product || '').trim());
  return match ? match[1].toUpperCase() : '';
}

/**
 * Classifica um material/produto RSU de qualquer cooperativa em uma categoria
 * unificada para os gráficos do Dashboard da Reciclarenda.
 */
export function rsuCategoryOf(input: {
  code?: string;
  name?: string;
  product?: string;
  companyOdooId?: string;
}): string {
  const code = String(input.code || '').trim().toUpperCase() || extractBracketCode(input.product || '');
  const companyId = Number(input.companyOdooId || 0) || undefined;
  const material = code ? findBagMaterial(code, companyId) || findBagMaterial(code) : undefined;

  const text = fold([material?.name, input.name, input.product].filter(Boolean).join(' '));
  const odooCat = fold(material?.category || '');

  // Papelão / Tetra Pak / Papel
  if (/\b(papelao|caixaria)\b/.test(text)) return 'Papelão';
  if (/\b(tetra|leite)\b/.test(text)) return 'Tetra Pak / Leite';
  if (/\b(papel|jornal|misto|terceira)\b/.test(text) || odooCat === 'papel') return 'Papel';

  // Isopor
  if (/\bisopor\b/.test(text) || odooCat === 'isopor') return 'Isopor';

  // Eletroeletrônico
  if (/\b(bateria|eletronico|placa digital)\b/.test(text) || odooCat.includes('eletro')) {
    return 'Eletroeletrônico';
  }

  // Plásticos (PET antes de Óleo para "PET OLEO" / "P OLEO" não cair em Óleo)
  if (/\bpet\b|\bp\s+oleo\b/.test(text)) return 'PET';
  if (/\boleo\b/.test(text) || odooCat === 'oleo') return 'Óleo';
  if (/\b(pead|pad|bombona|bombonas|galao)\b/.test(text)) return 'PEAD';
  if (/\b(pp|balde|bacia|manteiga|engradado)\b/.test(text)) return 'PP';
  if (/\b(pvc|ps|copinho|danone)\b|p\.s\b/.test(text)) return 'PS / Copinho / PVC';
  if (/\b(plastico|pl\s+fino|cristal|sacola|sacolinha|s\s+preto|rafia|cl)\b/.test(text)) {
    return 'Plástico Fino / Sacola';
  }

  // Metais
  if (/\b(aluminio|latinha|marmita|marmitex)\b/.test(text)) return 'Alumínio';
  if (/\b(ferro|ferroso)\b/.test(text) || odooCat === 'metal ferroso') return 'Ferro / Sucata';
  if (/\b(cobre|metal|metalica|antimonio|inox|radiador|chaparia|tampinha|persiana|panela)\b/.test(text)) {
    return 'Cobre / Metais Não Ferrosos';
  }
  if (/\bsucata\b/.test(text)) return 'Ferro / Sucata';

  // Vidro
  if (
    /\b(vidro|garrafa|garrafas|garrafao|longneck|litrinho|pote|potes|potao|berlim|bordaleza|cilindrinho|granada|heineken|jamel|palmito|presidente|vinho|pinga|suco|zaelao)\b/.test(
      text,
    ) ||
    odooCat === 'vidro'
  ) {
    return 'Vidro';
  }

  // Fallback pela categoria do Odoo
  if (odooCat === 'plastico') return 'Plástico Fino / Sacola';
  if (odooCat === 'metal nao ferroso') return 'Cobre / Metais Não Ferrosos';
  return 'Outros';
}
