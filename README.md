# auto-ontology

[![npm version](https://img.shields.io/npm/v/auto-ontology.svg)](https://www.npmjs.com/package/auto-ontology)
[![npm downloads](https://img.shields.io/npm/dw/auto-ontology.svg)](https://www.npmjs.com/package/auto-ontology)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](./package.json)
[![node](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](./package.json)

Zero-dependency, 100% local CLI and Node.js library that turns **SQL DDL** (PostgreSQL, MySQL, SQL Server, SQLite), **Prisma (`schema.prisma`)**, and **OpenAPI 3.x** schemas into starter **Operational Ontologies**, **Model Context Protocol (MCP) tool definitions**, **Mermaid ER graphs**, **strict TypeScript types**, and **CI agent-readiness audits**.

Built and open-sourced by **[Naditu](https://naditu.com/ontology)** (with open reference specs on [ontoloji.org](https://ontoloji.org)).

![auto-ontology v0.2.0 architecture overview: SQL, Prisma and OpenAPI to Operational Ontology, MCP tools and CI agent-readiness audits](https://raw.githubusercontent.com/naditu-org/auto-ontology/main/docs/auto-ontology-v0-2-0-plate.png)

---

## Try It in 3 Seconds (No Schema File Needed)

```bash
npx auto-ontology demo
```

This runs on a bundled enterprise mini-ERP schema (`accounts`, `sales_orders`, `warehouses`, `products`, `order_lines`, `audit_logs`) and prints inferred `ObjectTypes`, multi-role `LinkTypes`, generated MCP tools, and an AI Agent-Readiness Score.

---

## Why Engineers Use `auto-ontology`

Naive schema-to-LLM tools dump raw SQL tables into prompts, collapse multiple foreign keys between the same tables, and expose raw PII or blind write queries to agents. `auto-ontology` fixes the static modeling layer in one fast, deterministic command:

1. **Multi-Role Bidirectional LinkTypes:** Preserves every foreign key between the same table pair as a named edge (for example, `bill_to_id` vs `ship_to_id`, `CLIENTREF` vs `RECVREF` in Logo Tiger, or `VBPA` `RE` vs `WE` in SAP) instead of collapsing `(SalesOrder, Account)` into one ambiguous link.
2. **Real-World SQL & Legacy ERP Support:** Parses `CREATE TABLE`, post-table `ALTER TABLE ... ADD FOREIGN KEY`, `CREATE TYPE ... AS ENUM`, `CHECK (col IN (...))`, `COMMENT ON TABLE/COLUMN`, directory-based SQL migrations, and `stdin` pipes (`pg_dump --schema-only`). Detects undeclared implicit foreign keys (`warehouse_id` without a DB constraint) common in legacy ERP databases.
3. **Instant Safe-by-Default MCP Tool Manifests:** Generates `get_<object>`, bounded `search_<object>`, multi-role `traverse_<object>_<role>`, and staged `propose_<action>` tools (requiring `idempotency_key`, `if_match_etag`, and `reason`). Columns classified as `secret` (`password_hash`, `api_key`, `access_token`) are automatically stripped from MCP and TypeScript projections.
4. **CI Agent-Readiness Linter & Schema Drift Differ:** Scores your schema (`0–100`), flags missing primary keys, exposed secrets/PII/cost margins, missing optimistic concurrency columns, and catches breaking ontology drift in pull requests.

---

## CLI Usage

```bash
# Inspect SQL DDL, a migrations directory, Prisma schema, or OpenAPI JSON
npx auto-ontology inspect ./schema.sql --out ./ontology.json
npx auto-ontology inspect ./migrations/ --format markdown --out ./ONTOLOGY.md
npx auto-ontology inspect ./prisma/schema.prisma --format mermaid --out ./ontology.mmd
npx auto-ontology inspect ./openapi.json --format ts --out ./ontology.types.ts

# Generate Model Context Protocol (MCP) tool definitions
npx auto-ontology mcp ./schema.sql --out ./mcp-tools.json
pg_dump --schema-only mydb | npx auto-ontology mcp - > mcp-tools.json

# Run CI agent-readiness lint audit (exits 1 on errors)
npx auto-ontology lint ./schema.sql --fail-on error
npx auto-ontology lint ./prisma/schema.prisma --json

# Detect breaking ontology changes & newly exposed PII between releases
npx auto-ontology diff ./v1/schema.sql ./v2/schema.sql --fail-on-breaking
```

### Supported Inputs

| Input Format | File Extensions / Flag | Parsed Constructs |
| :--- | :--- | :--- |
| PostgreSQL / MySQL / MSSQL / SQLite DDL | `.sql`, `.ddl`, directory of `.sql`, or `-` (stdin) | `CREATE TABLE`, `ALTER TABLE` PK/FK, `ENUM`, `CHECK IN`, `COMMENT ON`, inline `COMMENT` |
| Prisma Schema | `.prisma` | `model`, `enum`, `@id`, `@@id`, `@unique`, `@map`, `@@map`, multi-role `@relation`, `///` docs |
| OpenAPI 3.x / JSON Schema | `.json` | `components.schemas`, `$defs`, `$ref` multi-role relations, `enum`, `required`, `description` |

### Supported Outputs (`--format`)

| Format | Flag | Purpose |
| :--- | :--- | :--- |
| Operational Ontology JSON | `--format json` (default) | Typed `ObjectTypes`, `LinkTypes`, `Interfaces`, `ActionTypes`, `diagnostics`, `summary` |
| MCP Tool Manifest | `--format mcp` (or `mcp` subcommand) | JSON Schema MCP tools (`get_*`, `search_*`, `traverse_*`, staged `propose_*`) |
| Mermaid ER Diagram | `--format mermaid` | Multi-role `erDiagram` ready for GitHub, Notion, or architecture docs |
| TypeScript Types | `--format ts` | Strict `interface` definitions + `GovernedActionEnvelope` (secrets excluded) |
| Markdown Audit Report | `--format markdown` | Shareable engineering report with tables, lint findings, and Mermaid diagram |

---

## Programmatic API

```bash
npm install auto-ontology
```

```js
import {
  inferOntologyFromSql,
  inferOntologyFromPrisma,
  inferOntologyFromOpenApi,
  emitMcpTools,
  emitMermaid,
  emitTypeScript,
  lintOntology,
  diffOntologies,
} from 'auto-ontology';

const ontology = inferOntologyFromSql(sqlDdl);
const lint = lintOntology(ontology);
const mcpManifest = emitMcpTools(ontology);
const mermaidGraph = emitMermaid(ontology);
const tsTypes = emitTypeScript(ontology);

console.log(ontology.summary);
// { objectTypes: 6, linkTypes: 5, actionTypes: 6, multiRolePairs: 1, sensitiveColumns: 6, agentReadinessScore: 52 }
```

---

## CI Integration (GitHub Actions)

Gate pull requests so no migration accidentally exposes an unmasked secret column or breaks an agent's MCP tool contract:

```yaml
- name: Audit schema for AI agent readiness
  run: |
    npx auto-ontology lint ./migrations/ --fail-on error
    npx auto-ontology diff ./schema.main.sql ./schema.pr.sql --fail-on-breaking
```

---

## From Static Schema to Live Production ERP Ontology (Naditu)

`auto-ontology` is intentionally 100% local, zero-dependency, and focused on **build-time modeling, linting, and code generation**.

When your team is ready to run this ontology **live against production ERPs and operational databases**, **[Naditu](https://naditu.com/ontology)** provides the governed execution runtime:

| Capability | `auto-ontology` (Open Source CLI) | [Naditu Platform](https://naditu.com/ontology) |
| :--- | :--- | :--- |
| Schema-to-Ontology inference (SQL, Prisma, OpenAPI) | Included (MIT, local) | Continuous live sync + schema drift alerts |
| Multi-role LinkType & undeclared FK detection | Included | Pre-mapped ERP graphs ([SAP, Logo Tiger, Netsis, Nebim V3, Odoo, Oracle, Dynamics 365](https://naditu.com/connectors)) |
| PII / secret / financial cost column detection | Static lint warnings | Deterministic row-level RBAC & field masking in middleware ([Security](https://naditu.com/security)) |
| Governed writes (`ActionTypes`) | MCP tool stubs (`propose_*`) | Live `DRAFT -> PENDING_HUMAN_EVALUATION -> COMMITTED` approval workflows with official ERP APIs |
| Concurrency, idempotency & auditability | Schema checks & ETag hints | Enforced `If-Match` ETags, idempotency keys & tamper-evident audit logs |

- Explore the architecture: **[naditu.com/ontology](https://naditu.com/ontology)**
- Browse native ERP connectors: **[naditu.com/connectors](https://naditu.com/connectors)**
- Review security & governance controls: **[naditu.com/security](https://naditu.com/security)**
- Documentation & live walkthrough: **[naditu.com/docs](https://naditu.com/docs)** | **[naditu.com/demo](https://naditu.com/demo)**
- Open ontology glossary & guides: **[ontoloji.org](https://ontoloji.org)**

---

## Enterprise Architecture & Standards References

For engineers moving from static schema inference into governed MCP tool design, write-gated ERP execution, and multi-client protocol compatibility:

| Reference | Scope | Engineering Focus |
| :--- | :--- | :--- |
| [Enterprise MCP Client & Protocol Support Matrix](https://naditu.com/blog/enterprise-mcp-client-support-matrix-streamable-http-cimd-tasks-skills) | Naditu Engineering | Side-by-side compatibility across MCP hosts for Streamable HTTP, CIMD auth, async tasks, and skills |
| [Operational Ontology: Action Types, Links & Interfaces](https://naditu.com/blog/palantir-ontology-action-types-links-and-interfaces-for-erp) | Naditu Engineering | Designing typed `ObjectTypes`, multi-role `LinkTypes`, `Interfaces`, and transactional `ActionTypes` on ERP data |
| [20+ Governed ERP & Database Connectors](https://naditu.com/connectors) | Naditu Platform | Native integration patterns for SAP, Logo Tiger, Netsis, Nebim V3, Odoo, Oracle NetSuite, Dynamics 365, and SQL stores |
| [Vendor-Neutral Enterprise Ontology Reference](https://ontoloji.org/en/what-is-ontology) | Ontoloji.org (CC BY 4.0) | Core semantics of operational ontologies vs. raw SQL tables, BI semantic layers, and graph stores |
| [Agent Harness vs. Ontology: MCP Write-Gate Blueprint](https://ontoloji.org/en/guides/agent-harness-vs-ontology-architecture) | Ontoloji.org (CC BY 4.0) | Separating agent loop orchestration from deterministic schema contracts, ETag concurrency, and approval write-gates |
| [MCP Client Capabilities & Protocol Reference](https://ontoloji.org/en/glossary/mcp-client-capabilities-matrix) | Ontoloji.org (CC BY 4.0) | Formal glossary specification for MCP client transport, capability negotiation, and tool-annotation invariants |
| [Live Open Ontology MCP Endpoint (`https://ontoloji.org/mcp`)](https://ontoloji.org/mcp) | Ontoloji.org MCP | Zero-install Streamable HTTP MCP server exposing the bilingual ontology glossary and architecture guides to coding agents |

---

## Examples

Ready-to-run sample schemas are bundled in [`./examples`](./examples):
- [`examples/erp-sample.sql`](./examples/erp-sample.sql) (PostgreSQL ERP schema with multi-role FKs, ENUMs, and undeclared joins)
- [`examples/ecommerce.prisma`](./examples/ecommerce.prisma) (Prisma schema with multi-role `@relation` billing/shipping links)
- [`examples/openapi-orders.json`](./examples/openapi-orders.json) (OpenAPI 3.1 procurement schema)

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md) and run `npm test` before opening a pull request.

## License

MIT. Maintained by [Naditu](https://naditu.com).
