import test from 'node:test';
import assert from 'node:assert/strict';
import { inferOntologyFromSql } from '../src/infer-sql.mjs';

test('infers ObjectTypes and preserves multi-role bidirectional LinkTypes between the same table pair', () => {
  const sql = `
    CREATE TABLE accounts (
      id BIGINT PRIMARY KEY,
      code VARCHAR(32) NOT NULL,
      legal_name VARCHAR(255) NOT NULL
    );

    CREATE TABLE sales_orders (
      id BIGINT PRIMARY KEY,
      order_number VARCHAR(64) NOT NULL,
      bill_to_id BIGINT NOT NULL REFERENCES accounts(id),
      ship_to_id BIGINT NOT NULL,
      FOREIGN KEY (ship_to_id) REFERENCES accounts(id)
    );
  `;

  const spec = inferOntologyFromSql(sql);
  assert.equal(spec.summary.objectTypes, 2);
  assert.equal(spec.summary.linkTypes, 2);
  assert.equal(spec.summary.actionTypes, 2);

  const forwardNames = spec.linkTypes.map((l) => l.forwardApiName).sort();
  assert.deepEqual(forwardNames, ['billTo', 'shipTo']);
  assert.equal(spec.linkTypes[0].multiRoleSafe, true);
  assert.equal(spec.linkTypes[1].multiRoleSafe, true);
});
