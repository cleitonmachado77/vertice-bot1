import assert from 'node:assert/strict';
import test from 'node:test';
import { menuPromptVisible } from './bot-menu-rules.js';
import { materialsForCompany } from './bag-materials.js';
import { interpretFardoSales } from './fardo-sale.js';

const materials = materialsForCompany(20);
const read = (text: string) =>
  interpretFardoSales(text, materials).understood.map((item) => `${item.fardos} ${item.code} ${item.weight}`);

test('lista de clientes não é tratada como menu', () => {
  assert.equal(menuPromptVisible('Cliente — escolha o número:\n1) AGEU\n2) BRASILON\nDigite o número da opção.'), false);
  assert.equal(menuPromptVisible('Bom dia! O que deseja fazer hoje?\n\n1) Venda\n\nDigite o número da opção.'), true);
  assert.equal(menuPromptVisible('Venda de Fardos\n\n1) Registrar\n0) Voltar\n\nDigite o número da opção.'), true);
});

test('ponto de milhar no peso', () => {
  assert.deepEqual(read('pbc 4.317 kg'), ['1 PBC 4317']);
  assert.deepEqual(read('tet 4073 kg, tet 1.373 kg, tet 2660 kg,  tet 2410 kg'), ['4 TET 10516']);
  assert.deepEqual(read('sui 181,4 kg'), ['1 SUI 181.4']);
  assert.deepEqual(read('pbc 87.5 kg'), ['1 PBC 87.5']);
});

test('peso sem kg e fardos sem vírgula', () => {
  assert.deepEqual(read('pbc 440'), ['1 PBC 440']);
  assert.deepEqual(read('suf 2.310 kg,  suf 1.590,  suf 2.720 kg suf 2.640 kg'), ['4 SUF 9260']);
  assert.deepEqual(read('pbc 2'), []);
});