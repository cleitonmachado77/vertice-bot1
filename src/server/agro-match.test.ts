import assert from 'node:assert/strict';
import test from 'node:test';
import { findByName, findCatalogProduct, suggestClosest } from './agro-match.js';
import type { AgroProduct } from './agro-model.js';

const product = (id: string, sigla: string, name: string) => ({ id, sigla, name }) as AgroProduct;
const CATALOG = [product('1', 'ABA', 'ABACATE - KG'), product('2', 'ABX', 'ABACAXI - UNID'), product('3', 'CEN', 'CENOURA - KG')];

test('produto: sigla, nome parcial e sigla dentro da frase', () => {
  assert.equal(findCatalogProduct(CATALOG, 'aba')?.id, '1');
  assert.equal(findCatalogProduct(CATALOG, 'abacaxi')?.id, '2');
  assert.equal(findCatalogProduct(CATALOG, 'CEN 100 kg')?.id, '3');
  assert.equal(findCatalogProduct(CATALOG, 'abacte'), undefined);
  const lettuces = [product('4', 'ALC', 'ALFACE CRESPA'), product('5', 'ALL', 'ALFACE LISA')];
  assert.equal(findCatalogProduct(lettuces, 'alface'), undefined);
  assert.equal(findCatalogProduct(lettuces, 'crespa')?.id, '4');
  const coara = [
    product('6', 'ACH', 'ALFACE CRESPA HIDRO - PCTE'),
    product('7', 'ACK', 'ALFACE CRESPA - KG'),
    product('8', 'ALC', 'ALFACE CRESPA - PCTE'),
    product('9', 'ACO', 'ALFACE CRESPA ORGANICA - PCTE'),
  ];
  assert.equal(findCatalogProduct(coara, 'ACH')?.id, '6');
  assert.equal(findCatalogProduct(coara, 'Alface ach')?.id, '6');
  assert.equal(findCatalogProduct(coara, 'ACK 400 mudas')?.id, '7');
  assert.equal(findCatalogProduct(coara, 'alface crespa'), undefined);
});

test('sugere o nome mais curto quando vários começam igual', () => {
  const closest = suggestClosest('alface crespa', [
    { label: 'ACH (ALFACE CRESPA HIDRO - PCTE)', keys: ['ACH', 'ALFACE CRESPA HIDRO - PCTE'] },
    { label: 'ACK (ALFACE CRESPA - KG)', keys: ['ACK', 'ALFACE CRESPA - KG'] },
    { label: 'ALC (ALFACE CRESPA - PCTE)', keys: ['ALC', 'ALFACE CRESPA - PCTE'] },
    { label: 'ACO (ALFACE CRESPA ORGANICA - PCTE)', keys: ['ACO', 'ALFACE CRESPA ORGANICA - PCTE'] },
  ]);
  assert.ok(closest.includes('ALC (ALFACE CRESPA - PCTE)'));
  assert.ok(closest.includes('ACK (ALFACE CRESPA - KG)'));
});

const PRODUCTS = [
  { label: 'ABA (ABACATE - KG)', keys: ['ABA', 'ABACATE - KG'] },
  { label: 'ABM (ABACATE MARGARIDA - KG)', keys: ['ABM', 'ABACATE MARGARIDA - KG'] },
  { label: 'ABX (ABACAXI - UNID)', keys: ['ABX', 'ABACAXI - UNID'] },
  { label: 'CEN (CENOURA - KG)', keys: ['CEN', 'CENOURA - KG'] },
];

test('sugere até 3 produtos parecidos com erro de digitação', () => {
  const closest = suggestClosest('abacte', PRODUCTS);
  assert.ok(closest.length >= 2 && closest.length <= 3);
  assert.equal(closest[0], 'ABA (ABACATE - KG)');
  assert.ok(!closest.includes('CEN (CENOURA - KG)'));
});

test('sigla trocada ainda encontra o produto', () => {
  assert.equal(suggestClosest('cem', PRODUCTS)[0], 'CEN (CENOURA - KG)');
});

test('nada parecido não sugere nada', () => {
  assert.deepEqual(suggestClosest('trator', PRODUCTS), []);
});

test('local de entrega: acento e parte do nome', () => {
  const points = ['Sacolão', 'Escola Municipal', 'Escola Estadual', 'Coara'];
  assert.equal(findByName(points, 'sacolao'), 'Sacolão');
  assert.equal(findByName(points, 'municipal'), 'Escola Municipal');
  assert.equal(findByName(points, 'escola'), undefined);
});
