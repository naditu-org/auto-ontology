# Contributing to auto-ontology

Thank you for helping improve `auto-ontology`!

## Guiding Principles

- **Zero runtime dependencies:** Keep `package.json` free of external runtime dependencies so `npx auto-ontology` starts instantly and runs safely in air-gapped or strict enterprise CI environments.
- **Zero telemetry:** Never add analytics, network calls, or phone-home behavior.
- **Pipe-safe Unix CLI:** Keep `stdout` strictly machine-readable when emitting `json`, `mcp`, `mermaid`, `ts`, or `markdown` without `--out`.
- **Multi-role fidelity:** Never collapse multiple relationships between the same two ObjectTypes.

## Local Development

```bash
git clone https://github.com/naditu-org/auto-ontology.git
cd auto-ontology
npm test
npm run demo
```

## Ideas Welcome

- Additional schema parsers (DBML, Drizzle ORM, TypeORM, GraphQL SDL, dbt `schema.yml`)
- Dialect-specific SQL edge cases (Oracle, Snowflake, BigQuery, ClickHouse)
- Additional lint rules for AI agent safety and ERP data integrity

For production ERP runtime questions or enterprise connectors, visit [naditu.com/ontology](https://naditu.com/ontology).
