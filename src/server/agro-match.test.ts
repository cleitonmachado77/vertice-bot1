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
