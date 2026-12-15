/**
 * Bundled realistic mini-ERP SQL DDL sample used by `auto-ontology demo`.
 * Demonstrates multi-role LinkTypes (bill_to_id vs ship_to_id), ALTER TABLE FKs,
 * undeclared legacy ERP FKs, PostgreSQL ENUMs, PII/financial masking detection,
 * optimistic concurrency checks, and append-only audit logs.
 */

export const SAMPLE_ERP_SQL = `-- Enterprise Mini-ERP Schema (PostgreSQL DDL)
CREATE TYPE order_status AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SHIPPED', 'CANCELLED');

CREATE TABLE accounts (
  id BIGINT PRIMARY KEY,
  tenant_id UUID NOT NULL,
  code VARCHAR(32) NOT NULL UNIQUE,
  legal_name VARCHAR(255) NOT NULL,
  tax_id VARCHAR(32) NOT NULL,
  iban VARCHAR(34),
  billing_email VARCHAR(255),
  credit_limit NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE accounts IS 'Legal counterparties (customers and suppliers) in the ERP master ledger.';
COMMENT ON COLUMN accounts.tax_id IS 'National tax identification number (VKN / EIN / VAT).';

CREATE TABLE warehouses (
  id BIGINT PRIMARY KEY,
  tenant_id UUID NOT NULL,
  code VARCHAR(16) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE sales_orders (
  id BIGINT PRIMARY KEY,
  tenant_id UUID NOT NULL,
  order_number VARCHAR(64) NOT NULL UNIQUE,
  status order_status NOT NULL DEFAULT 'DRAFT',
  currency VARCHAR(3) NOT NULL DEFAULT 'USD',
  total_amount NUMERIC(14,2) NOT NULL,
  bill_to_id BIGINT NOT NULL REFERENCES accounts(id),
  ship_to_id BIGINT NOT NULL,
  warehouse_id BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE sales_orders IS 'Customer sales orders with distinct billing and shipping accounts.';

ALTER TABLE sales_orders
  ADD CONSTRAINT fk_sales_orders_ship_to FOREIGN KEY (ship_to_id) REFERENCES accounts(id);

-- Notice: warehouse_id intentionally omits a FOREIGN KEY constraint, mimicking legacy ERPs.
-- auto-ontology detects it as an inferred LinkType and flags undeclared-foreign-key.

CREATE TABLE products (
  id BIGINT PRIMARY KEY,
  sku VARCHAR(64) NOT NULL UNIQUE,
  name VARCHAR(255) NOT NULL,
  unit_price NUMERIC(12,2) NOT NULL,
  unit_cost NUMERIC(12,2) NOT NULL,
  currency VARCHAR(3) NOT NULL DEFAULT 'USD',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE order_lines (
  sales_order_id BIGINT NOT NULL REFERENCES sales_orders(id),
  product_id BIGINT NOT NULL REFERENCES products(id),
  quantity NUMERIC(12,3) NOT NULL,
  unit_price NUMERIC(12,2) NOT NULL,
  PRIMARY KEY (sales_order_id, product_id)
);

CREATE TABLE audit_logs (
  id BIGINT PRIMARY KEY,
  actor_email VARCHAR(255) NOT NULL,
  action VARCHAR(64) NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;
