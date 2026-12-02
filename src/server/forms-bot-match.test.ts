import assert from 'node:assert/strict';
import test from 'node:test';
import { fardoSaleListsCompanyVendors } from './forms-bot-match.js';

test('venda de fardos usa os fornecedores da empresa no Odoo', () => {
  assert.equal(
    fardoSaleListsCompanyVendors([{ export_field: 'customer' }, { export_field: 'fardo_sale' }]),
    true,
  );
  assert.equal(fardoSaleListsCompanyVendors([{ export_field: 'customer' }]), false);
  assert.equal(fardoSaleListsCompanyVendors([]), false);
  assert.equal(fardoSaleListsCompanyVendors(undefined), false);
});
