/**
 * Cadastra os produtores reais da Coara (empresa 2) e inclui cada um
 * nos padrões de envio que já existem (Plantio, Colheita, Entrega, Custos).
 *
 * Área informada em metros entra como m² convertida para hectare (÷ 10.000),
 * que é a unidade do cadastro. Hectare informado permanece em hectare.
 *
 *   npx tsx scripts/seed-coara-producers.ts
 */
import { syncAgroBotQuestionnaire } from '../src/server/agro-bot.js';
import { closeDatabase, initDatabase, one, run } from '../src/server/db.js';
import { loadEnv } from '../src/server/env.js';
import { listAgroPresets, saveAgroPreset } from '../src/server/agro-presets.js';
import {
  listAgroSettings,
  saveAgroPlot,
  saveAgroProducer,
  saveAgroProperty,
} from '../src/server/agro-settings.js';

const COMPANY_ID = '2';

type PlotSpec = { code: string; name: string; areaHa: number };
type PropertySpec = { name: string; plots: PlotSpec[] };
type ProducerSpec = {
  name: string;
  phone: string;
  city: string;
  state: string;
  totalAreaHa: number;
  properties: PropertySpec[];
};

/** 1.000 m² = 0,1 ha. */
const m2 = (squareMeters: number) => Math.round((squareMeters / 10000) * 1000) / 1000;

const PRODUCERS: ProducerSpec[] = [
  {
    name: 'Elcio Bartz',
    phone: '42984393130',
    city: 'Arapongas',
    state: 'PR',
    totalAreaHa: m2(5000),
    properties: [
      {
        name: 'Chácara Esperança',
        plots: [
          { code: '1', name: '1', areaHa: m2(3000) },
          { code: '2', name: '2', areaHa: m2(2000) },
        ],
      },
    ],
  },
  {
    name: 'Wagner Antônio Borges Ferreira',
    phone: '43996549087',
    city: 'Arapongas',
    state: 'PR',
    // Talhões da Xapuri somam 7.000 m²; o "5 mil metros" do recado não fecha com eles.
    totalAreaHa: m2(7000),
    properties: [
      {
        name: 'Chácara Xapuri',
        plots: [
          { code: '1', name: '1', areaHa: m2(1000) },
          { code: '2', name: '2', areaHa: m2(3000) },
          { code: '3', name: '3', areaHa: m2(3000) },
        ],
      },
    ],
  },
  {
    name: 'Francisco Stramowski',
    phone: '43984138663',
    city: 'Arapongas',
    state: 'PR',
    totalAreaHa: m2(700 + 1000 + 3000),
    properties: [
      {
        name: 'Sítio São Jorge',
        plots: [
          { code: '1', name: '1', areaHa: m2(700) },
          { code: '2', name: '2', areaHa: m2(1000) },
          { code: '3', name: '3', areaHa: m2(3000) },
        ],
      },
    ],
  },
  {
    name: 'Eliane Santos de Oliveira de Morais',
    phone: '44998805563',
    city: 'Cambira',
    state: 'PR',
    totalAreaHa: 8.1,
    properties: [
      {
        name: 'Chácara São João',
        plots: [
          { code: '1', name: 'Estufa', areaHa: m2(2200) },
          { code: '2', name: 'Estufa 2', areaHa: m2(700) },
          { code: '3', name: 'Mamão', areaHa: 0.5 },
          { code: '4', name: 'Abobrinha', areaHa: m2(2000) },
          { code: '5', name: 'Banana', areaHa: 2.5 },
        ],
      },
    ],
  },
];

loadEnv();
await initDatabase();

try {
  const company = await one<{ id: string; name: string }>(
    `SELECT id, name FROM forms_companies WHERE id = $1`,
    [COMPANY_ID],
  );
  if (!company) throw new Error('Empresa Coara (id=2) não encontrada');

  const contactIds: string[] = [];

  for (const spec of PRODUCERS) {
    const current = await one<{ id: string }>(
      `SELECT id FROM agro_producers
       WHERE company_odoo_id = $1 AND lower(name) = lower($2) AND active = 1`,
      [COMPANY_ID, spec.name],
    );
    const producer = await saveAgroProducer(
      COMPANY_ID,
      {
        name: spec.name,
        phone: spec.phone,
        city: spec.city,
        state: spec.state,
        totalArea: spec.totalAreaHa,
      },
      current?.id || '',
    );
    if (!producer.contactId) {
      throw new Error(`Não foi possível criar o contato de WhatsApp de ${spec.name}`);
    }
    await run(`UPDATE contacts SET bot_enabled = 1, updated_at = NOW() WHERE id = $1`, [producer.contactId]);
    contactIds.push(producer.contactId);
    console.log(`Produtor: ${producer.name} · ${producer.city}/${producer.state} · ${producer.phone}`);

    for (const propertySpec of spec.properties) {
      const existingProperty = producer.properties.find(
        (item) => item.name.toLowerCase() === propertySpec.name.toLowerCase(),
      );
      const property = await saveAgroProperty(
        COMPANY_ID,
        { name: propertySpec.name, producerId: producer.id },
        existingProperty?.id || '',
      );
      console.log(`  Propriedade: ${property.name}`);

      const settings = await listAgroSettings(COMPANY_ID);
      const savedProperty = settings.producers
        .find((item) => item.id === producer.id)
        ?.properties.find((item) => item.id === property.id);

      for (const plotSpec of propertySpec.plots) {
        const existingPlot = savedProperty?.plots.find(
          (item) => item.code.toLowerCase() === plotSpec.code.toLowerCase(),
        );
        const plot = await saveAgroPlot(
          COMPANY_ID,
          {
            propertyId: property.id,
            code: plotSpec.code,
            name: plotSpec.name,
            area: plotSpec.areaHa,
          },
          existingPlot?.id || '',
        );
        console.log(`    Talhão ${plot.code} · ${plot.name} · ${plot.area} ha`);
      }
    }
  }

  const example = await one<{ id: string }>(
    `SELECT contact_id AS id FROM agro_producers
     WHERE company_odoo_id = $1 AND lower(name) = 'wagner' AND active = 1`,
    [COMPANY_ID],
  );
  const recipients = [...new Set([...(example?.id ? [example.id] : []), ...contactIds])];

  for (const kind of ['agro_plantio', 'agro_colheita', 'agro_entrega', 'agro_custo']) {
    const presets = await listAgroPresets(COMPANY_ID, kind);
    if (!presets.length) throw new Error(`Nenhum padrão ${kind} na Coara para usar de modelo`);
    for (const preset of presets) {
      const saved = await saveAgroPreset(
        COMPANY_ID,
        {
          kind: preset.kind,
          name: preset.name,
          header: preset.header,
          visible: preset.visible,
          bot_enabled: true,
          bot_frequency: preset.bot_frequency,
          bot_weekday: preset.bot_weekday,
          bot_send_time: preset.bot_send_time,
          bot_template_id: preset.bot_template_id,
          bot_contact_ids: recipients,
          bot_rules: preset.bot_rules,
        },
        preset.id,
      );
      const questionnaire = await syncAgroBotQuestionnaire(saved);
      console.log(
        `Padrão ${saved.name}: ${saved.bot_contact_ids.length} produtores · ${saved.bot_frequency} ${saved.bot_send_time} → ${questionnaire?.id || '(sem bot)'}`,
      );
    }
  }
} finally {
  await closeDatabase();
}
