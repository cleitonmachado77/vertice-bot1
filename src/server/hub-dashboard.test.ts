import assert from 'node:assert/strict';
import test from 'node:test';
import { periodFromMonth } from './date-period.js';
import { buildReceipts, separationFromInventory } from './hub-dashboard.js';
import { PeriodSeries } from './period-series.js';

const DEC_2026 = periodFromMonth(12, 2026);

test('série por intervalo curto usa dias com rótulo dd/mm quando cruza meses', () => {
  const series = new PeriodSeries({ from: '2026-11-29', to: '2026-12-02' }, 'Bag');
  series.add(new Date(2026, 11, 1), 5, 'PET');
  const section = series.build(true);
  assert.deepEqual(section.daily.map((point) => point.label), ['29/11', '30/11', '01/12', '02/12']);
  assert.equal(section.daily[2]?.value, 5);
});

test('série por intervalo longo ou todo o período agrupa por mês', () => {
  const long = new PeriodSeries({ from: '2026-11-15', to: '2027-02-10' }, 'R$');
  long.add(new Date(2027, 0, 20), 10);
  assert.deepEqual(long.build(false).daily.map((point) => point.label), ['Nov/26', 'Dez/26', 'Jan/27', 'Fev/27']);

  const all = new PeriodSeries({ from: '', to: '' }, 'R$');
  all.add(new Date(2026, 9, 3), 1);
  all.add(new Date(2026, 11, 3), 2);
  const section = all.build(false);
  assert.deepEqual(section.daily.map((point) => point.label), ['Out', 'Nov', 'Dez']);
  assert.equal(section.total, 3);
});

test('recebimento conta bags por tipo e ignora unidade sem conversão para kg', () => {
  const section = buildReceipts(
    [
      {
        header: { order_deadline: '07/12/2026', vendor: 'BRASILON' },
        status: 'draft',
        created_at: '2026-12-07T11:57:18.365Z',
        company_odoo_id: '20',
        lines: [
          {
            product: 'Bag',
            quantity: '8',
            uom: 'Unidade',
            bag_type: 'PET',
            bag_type_name: 'PET',
          },
          {
            product: 'Bag',
            quantity: '3',
            uom: 'Unidade',
            bag_type: 'PPM',
            bag_type_name: 'PP MANTEIGA',
          },
        ],
      },
      {
        header: { order_deadline: '07/12/2026' },
        status: 'cancel',
        created_at: '2026-12-07T10:00:00.000Z',
        company_odoo_id: '20',
        lines: [{ product: 'Bag', quantity: '99', uom: 'Unidade', bag_type: 'PET' }],
      },
    ],
    DEC_2026,
    { uoms: [], productUoms: new Map() },
  );

  assert.equal(section.unit, 'Bag');
  assert.equal(section.total, 11);
  assert.deepEqual(section.products, ['PET', 'PPM PP MANTEIGA']);
  assert.equal(section.daily[6]?.value, 11);
  assert.equal(section.dailyStacked?.[6]?.byProduct.PET, 8);
  assert.equal(section.dailyStacked?.[6]?.byProduct['PPM PP MANTEIGA'], 3);
});

test('recebimento com bags e kg no período prioriza bags', () => {
  const section = buildReceipts(
    [
      {
        header: { order_deadline: '05/12/2026' },
        status: 'purchase',
        created_at: '2026-12-05T12:00:00.000Z',
        lines: [{ product: 'Sucata', quantity: '120', uom: 'kg' }],
      },
      {
        header: { order_deadline: '05/12/2026' },
        status: 'draft',
        created_at: '2026-12-05T12:00:00.000Z',
        lines: [{ product: 'Bag', quantity: '8', uom: 'Unidade' }],
      },
    ],
    DEC_2026,
    { uoms: [], productUoms: new Map() },
  );

  assert.equal(section.unit, 'Bag');
  assert.equal(section.total, 8);
});

test('recebimento só em kg quando não há linha de bag', () => {
  const section = buildReceipts(
    [
      {
        header: { order_deadline: '05/12/2026' },
        status: 'purchase',
        created_at: '2026-12-05T12:00:00.000Z',
        lines: [{ product: 'Sucata', quantity: '120', uom: 'kg' }],
      },
    ],
    DEC_2026,
    { uoms: [], productUoms: new Map() },
  );

  assert.equal(section.unit, 'kg');
  assert.equal(section.total, 120);
});

test('separação conta a produção de bags e ignora o saldo que a prensagem já consumiu', () => {
  const section = separationFromInventory(
    [
      {
        header: { bag_type: 'CRI', bag_type_name: 'CRISTAL', counted_qty: '6', qty_on_hand: '2' },
        created_at: '2026-11-13T20:58:26.439Z',
      },
      {
        header: { bag_type: 'LEI', bag_type_name: 'LEITE', qty_on_hand: '4' },
        created_at: '2026-11-13T20:58:26.439Z',
      },
      {
        header: { bag_type: 'PAP', bag_type_name: 'PAPELAO', counted_qty: '12' },
        created_at: '2026-11-14T01:30:00.000Z',
      },
      {
        header: { bag_type: 'FER', bag_type_name: 'SUCATA DE FERRO', counted_qty: '1' },
        created_at: '2026-10-15T15:00:00.000Z',
      },
      {
        header: { name: 'Bag', qty_on_hand: '46' },
        created_at: '2026-11-13T20:58:26.439Z',
      },
    ],
    periodFromMonth(11, 2026),
  );

  assert.equal(section.total, 18);
  assert.equal(section.unit, 'Bag');
  assert.deepEqual(section.products, ['CRI CRISTAL', 'PAP PAPELAO']);
  assert.equal(section.daily[12]?.value, 18);
  assert.equal(section.dailyStacked?.[12]?.byProduct['CRI CRISTAL'], 6);
  assert.equal(section.dailyStacked?.[12]?.byProduct['PAP PAPELAO'], 12);
});
