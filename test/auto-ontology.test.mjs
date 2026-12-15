import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import {
  SAMPLE_ERP_SQL,
  diffOntologies,
  emitMarkdown,
  emitMcpTools,
  emitMermaid,
  emitTypeScript,
  inferOntology,
  inferOntologyFromOpenApi,
  inferOntologyFromPrisma,
  inferOntologyFromSql,
  lintOntology,
} from '../src/index.mjs';

const BIN = path.resolve(process.cwd(), 'bin/auto-ontology.mjs');
const EXAMPLES_DIR = path.resolve(process.cwd(), 'examples');

test('SQL parser handles PostgreSQL ENUM, ALTER TABLE FKs, COMMENT ON, implicit FKs, join tables & audit logs', () => {
  const spec = inferOntologyFromSql(SAMPLE_ERP_SQL);

  assert.equal(spec.sourceDialect, 'postgresql');
  assert.equal(spec.summary.objectTypes, 6);
  // bill_to_id (inline FK), ship_to_id (ALTER TABLE FK), warehouse_id (implicit FK), order_lines -> sales_orders & products
  assert.equal(spec.summary.linkTypes, 5);
  assert.equal(spec.summary.multiRolePairs, 1);

  const accounts = spec.objectTypes.find((o) => o.name === 'Accounts');
  assert.ok(accounts.description.includes('Legal counterparties'));
  assert.equal(accounts.properties.find((p) => p.column === 'tax_id').sensitivity, 'pii');
  assert.equal(accounts.properties.find((p) => p.column === 'iban').sensitivity, 'pii');
  assert.equal(accounts.properties.find((p) => p.column === 'credit_limit').sensitivity, 'financial_restricted');

  const orders = spec.objectTypes.find((o) => o.name === 'SalesOrders');
  assert.deepEqual(orders.properties.find((p) => p.column === 'status').enumValues, [
    'DRAFT',
    'PENDING_APPROVAL',
    'APPROVED',
    'SHIPPED',
    'CANCELLED',
  ]);
  assert.ok(orders.interfaces.includes('Auditable'));
  assert.ok(orders.interfaces.includes('TenantScoped'));
  assert.ok(orders.interfaces.includes('StatefulWorkflow'));
  assert.ok(orders.interfaces.includes('MonetaryRecord'));

  const implicitLink = spec.linkTypes.find((l) => l.forwardApiName === 'warehouse');
  assert.ok(implicitLink);
  assert.equal(implicitLink.declaredConstraint, false);
  assert.equal(implicitLink.confidence, 'inferred_from_naming');

  const orderLines = spec.objectTypes.find((o) => o.name === 'OrderLines');
  assert.equal(orderLines.isJoinTable, true);

  // Audit logs should NOT generate mutating update ActionTypes
  assert.equal(
    spec.actionTypes.some((a) => a.targetObject === 'AuditLogs'),
    false,
  );
  // SalesOrders has status enum -> transition ActionType generated
  assert.ok(spec.actionTypes.some((a) => a.name === 'transition_sales_orders_status'));
});

test('SQL parser supports MySQL backticks, inline ENUM, COMMENT and MSSQL [dbo].[table]', () => {
  const mysqlSql = `
    CREATE TABLE \`users\` (
      \`id\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Primary user id',
      \`email\` VARCHAR(255) NOT NULL,
      \`password_hash\` VARCHAR(255) NOT NULL,
      \`role\` ENUM('admin', 'operator', 'viewer') NOT NULL DEFAULT 'viewer',
      PRIMARY KEY (\`id\`)
    ) ENGINE=InnoDB COMMENT='Application user directory';
  `;
  const mysqlSpec = inferOntologyFromSql(mysqlSql);
  assert.equal(mysqlSpec.sourceDialect, 'mysql');
  assert.equal(mysqlSpec.objectTypes[0].description, 'Application user directory');
  assert.deepEqual(mysqlSpec.objectTypes[0].properties.find((p) => p.column === 'role').enumValues, [
    'admin',
    'operator',
    'viewer',
  ]);
  assert.equal(
    mysqlSpec.objectTypes[0].properties.find((p) => p.column === 'password_hash').sensitivity,
    'secret',
  );

  // Secret column must trigger an error diagnostic and be excluded from MCP and TS outputs
  const report = lintOntology(mysqlSpec);
  assert.equal(report.passed, false);
  assert.ok(report.diagnostics.some((d) => d.code === 'secret-column-exposed' && d.severity === 'error'));

  const mcp = emitMcpTools(mysqlSpec);
  const updateTool = mcp.tools.find((t) => t.name === 'propose_update_users');
  assert.equal('passwordHash' in updateTool.inputSchema.properties.patch.properties, false);

  const ts = emitTypeScript(mysqlSpec);
  assert.ok(ts.includes('Excluded from agent projection (sensitivity: secret): password_hash'));

  const mssql = `
    CREATE TABLE [dbo].[Customers] (
      [Id] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
      [Name] NVARCHAR(200) NOT NULL
    );
    CREATE TABLE [dbo].[Shipments] (
      [Id] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
      [CustomerId] UNIQUEIDENTIFIER NOT NULL
    );
    ALTER TABLE [dbo].[Shipments]
      ADD CONSTRAINT [FK_Shipments_Customers] FOREIGN KEY ([CustomerId]) REFERENCES [dbo].[Customers]([Id]);
  `;
  const mssqlSpec = inferOntologyFromSql(mssql);
  assert.equal(mssqlSpec.sourceDialect, 'mssql');
  assert.equal(mssqlSpec.summary.objectTypes, 2);
  assert.equal(mssqlSpec.summary.linkTypes, 1);
  assert.equal(mssqlSpec.objectTypes[0].sourceSchema, 'dbo');
});

test('Prisma parser extracts models, enums, @@map, /// comments, and multi-role @relation links', () => {
  const prismaSrc = fs.readFileSync(path.join(EXAMPLES_DIR, 'ecommerce.prisma'), 'utf8');
  const spec = inferOntologyFromPrisma(prismaSrc);

  assert.equal(spec.sourceDialect, 'prisma');
  assert.equal(spec.summary.objectTypes, 2);
  assert.equal(spec.summary.linkTypes, 2);
  assert.equal(spec.summary.multiRolePairs, 1);

  const invoice = spec.objectTypes.find((o) => o.name === 'Invoice');
  assert.equal(invoice.sourceTable, 'invoices');
  assert.ok(invoice.description.includes('Commercial invoice'));
  assert.deepEqual(invoice.properties.find((p) => p.column === 'status').enumValues, [
    'DRAFT',
    'ISSUED',
    'PAID',
    'VOID',
  ]);
  assert.deepEqual(
    spec.linkTypes.map((l) => l.forwardApiName).sort(),
    ['billTo', 'shipTo'],
  );
});

test('OpenAPI parser extracts ObjectTypes and multi-role $ref LinkTypes', () => {
  const openApiRaw = fs.readFileSync(path.join(EXAMPLES_DIR, 'openapi-orders.json'), 'utf8');
  const spec = inferOntologyFromOpenApi(openApiRaw);

  assert.equal(spec.sourceDialect, 'openapi-3.1.0');
  assert.equal(spec.summary.objectTypes, 2);
  assert.equal(spec.summary.linkTypes, 2);
  assert.equal(spec.summary.multiRolePairs, 1);
  assert.deepEqual(
    spec.linkTypes.map((l) => l.forwardApiName).sort(),
    ['deliverTo', 'vendor'],
  );
});

test('Emitters generate valid MCP tools, Mermaid diagram, TypeScript types, and Markdown report', () => {
  const spec = inferOntology(SAMPLE_ERP_SQL, { filename: 'erp.sql' });

  const mcp = emitMcpTools(spec);
  assert.ok(mcp.summary.totalTools > 15);
  assert.ok(mcp.tools.some((t) => t.name === 'traverse_sales_orders_bill_to'));
  assert.ok(mcp.tools.some((t) => t.name === 'traverse_sales_orders_ship_to'));
  assert.ok(mcp.tools.some((t) => t.name === 'propose_transition_sales_orders_status'));
  assert.ok(mcp._meta.note.includes('https://naditu.com/ontology'));

  const mmd = emitMermaid(spec);
  assert.ok(mmd.startsWith('erDiagram\n'));
  assert.ok(mmd.includes('SalesOrders }o--|| Accounts : "billTo"'));
  assert.ok(mmd.includes('SalesOrders }o--|| Accounts : "shipTo"'));
  assert.ok(mmd.includes('SalesOrders }o..o| Warehouses : "warehouse (inferred)"'));

  const ts = emitTypeScript(spec);
  assert.ok(ts.includes('export interface SalesOrders'));
  assert.ok(ts.includes('"DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "SHIPPED" | "CANCELLED"'));
  assert.ok(ts.includes('https://naditu.com/ontology'));

  const md = emitMarkdown(spec);
  assert.ok(md.includes('# Operational Ontology Report'));
  assert.ok(md.includes('```mermaid'));
  assert.ok(md.includes('https://naditu.com/ontology'));
});

test('diffOntologies detects breaking removals, type changes, and newly exposed PII', () => {
  const before = inferOntologyFromSql(`
    CREATE TABLE accounts (
      id BIGINT PRIMARY KEY,
      code VARCHAR(32) NOT NULL
    );
  `);
  const after = inferOntologyFromSql(`
    CREATE TABLE accounts (
      id UUID PRIMARY KEY,
      iban VARCHAR(34)
    );
  `);

  const diff = diffOntologies(before, after);
  assert.equal(diff.hasChanges, true);
  assert.ok(diff.breakingChanges >= 2); // code removed + id integer->uuid
  assert.equal(diff.newlyExposedSensitive.length, 1);
  assert.equal(diff.newlyExposedSensitive[0].property, 'iban');
});

test('CLI supports demo, inspect (file, dir, stdin), mcp, lint --fail-on, and diff', () => {
  const demoOut = execFileSync(process.execPath, [BIN, 'demo'], { encoding: 'utf8' });
  assert.ok(demoOut.includes('Enterprise Mini-ERP Schema'));
  assert.ok(demoOut.includes('https://naditu.com/ontology'));

  const mcpOut = execFileSync(process.execPath, [BIN, 'mcp', path.join(EXAMPLES_DIR, 'ecommerce.prisma')], {
    encoding: 'utf8',
  });
  const mcpJson = JSON.parse(mcpOut);
  assert.ok(mcpJson.tools.some((t) => t.name === 'traverse_invoice_bill_to'));

  // Stdin piping must keep stdout pure JSON
  const stdinOut = execFileSync(process.execPath, [BIN, 'inspect', '-'], {
    input: 'CREATE TABLE items (id INT PRIMARY KEY, sku VARCHAR(32) NOT NULL);',
    encoding: 'utf8',
  });
  const stdinJson = JSON.parse(stdinOut);
  assert.equal(stdinJson.summary.objectTypes, 1);

  // Directory ingestion of sorted .sql files
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-ont-'));
  fs.writeFileSync(path.join(tmpDir, '01_base.sql'), 'CREATE TABLE orgs (id INT PRIMARY KEY);');
  fs.writeFileSync(
    path.join(tmpDir, '02_child.sql'),
    'CREATE TABLE teams (id INT PRIMARY KEY, org_id INT REFERENCES orgs(id));',
  );
  const dirOut = execFileSync(process.execPath, [BIN, 'inspect', tmpDir], { encoding: 'utf8' });
  const dirJson = JSON.parse(dirOut);
  assert.equal(dirJson.summary.objectTypes, 2);
  assert.equal(dirJson.summary.linkTypes, 1);
  fs.rmSync(tmpDir, { recursive: true, force: true });

  // Lint --fail-on error returns exit code 1 when PK is missing
  let failedAsExpected = false;
  try {
    execFileSync(process.execPath, [BIN, 'lint', '-', '--fail-on', 'error', '--json'], {
      input: 'CREATE TABLE broken_table (email VARCHAR(255), api_key VARCHAR(128));',
      encoding: 'utf8',
    });
  } catch (err) {
    failedAsExpected = err.status === 1;
    const parsed = JSON.parse(err.stdout);
    assert.equal(parsed.passed, false);
    assert.equal(parsed.counts.errors, 2); // missing PK + secret api_key
  }
  assert.equal(failedAsExpected, true);
});
