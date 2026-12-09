import assert from 'node:assert/strict';
import test from 'node:test';
import { assignedCompanyId, companyFilterOf, contactInCompany } from './contact-scope.js';

const admin = { role: 'adm' as const, companyOdooId: '' };
const gestor = { role: 'user' as const, companyOdooId: '20' };

test('administrador da Reciclarenda vê todos e escolhe a entidade', () => {
  assert.equal(companyFilterOf(admin), null);
  assert.equal(assignedCompanyId(admin, '7'), '7');
  assert.equal(contactInCompany('', null), true);
  assert.equal(contactInCompany('20', null), true);
  assert.throws(() => assignedCompanyId(admin, '  '), /Selecione a entidade/);
});

test('gestor fica preso à própria entidade', () => {
  assert.equal(companyFilterOf(gestor), '20');
  assert.equal(assignedCompanyId(gestor, '7'), '20');
  assert.equal(assignedCompanyId(gestor, ''), '20');
  assert.equal(contactInCompany('20', '20'), true);
  assert.equal(contactInCompany('7', '20'), false);
  assert.equal(contactInCompany('', '20'), false);
});

test('gestor sem entidade não vê contato nenhum', () => {
  const loose = { role: 'user' as const, companyOdooId: '' };
  assert.equal(companyFilterOf(loose), '');
  assert.equal(contactInCompany('20', ''), false);
  assert.throws(() => assignedCompanyId(loose, '20'), /não está vinculada/);
});
