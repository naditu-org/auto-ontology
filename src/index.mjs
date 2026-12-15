/**
 * auto-ontology: Zero-dependency Operational Ontology inference, linting,
 * MCP tool generation, Mermaid diagrams, TypeScript types, and schema diffing.
 *
 * Built by Naditu (https://naditu.com/ontology) & ontoloji.org.
 */

import { buildOntology, ONTOLOGY_SCHEMA_URL, PACKAGE_VERSION } from './analyze.mjs';
import { parseSqlSchema } from './parsers/sql.mjs';
import { parsePrismaSchema } from './parsers/prisma.mjs';
import { parseOpenApiSchema } from './parsers/openapi.mjs';
import { emitMcpTools, emitMermaid, emitTypeScript, emitMarkdown } from './emitters.mjs';
import { diffOntologies } from './diff.mjs';
import { SAMPLE_ERP_SQL } from './sample-schema.mjs';

export function inferOntologyFromSql(sql, options = {}) {
  const parsed = parseSqlSchema(sql);
  return buildOntology(parsed, options);
}

export function inferOntologyFromPrisma(prismaSource, options = {}) {
  const parsed = parsePrismaSchema(prismaSource);
  return buildOntology(parsed, options);
}

export function inferOntologyFromOpenApi(openApiInput, options = {}) {
  const parsed = parseOpenApiSchema(openApiInput);
  return buildOntology(parsed, options);
}

/**
 * Auto-detect format (SQL DDL, Prisma schema, or OpenAPI / JSON Schema) by filename or content.
 */
export function inferOntology(content, options = {}) {
  const hint = String(options.filename || options.format || '').toLowerCase();
  const trimmed = String(content || '').trim();

  if (hint.endsWith('.prisma') || hint === 'prisma') {
    return inferOntologyFromPrisma(content, options);
  }
  if (hint.endsWith('.json') || hint === 'openapi' || hint === 'json-schema') {
    return inferOntologyFromOpenApi(content, options);
  }
  if (hint.endsWith('.sql') || hint === 'sql' || hint === 'ddl') {
    return inferOntologyFromSql(content, options);
  }

  // Content sniffing fallback
  if (trimmed.startsWith('{')) {
    return inferOntologyFromOpenApi(content, options);
  }
  if (/^\s*(?:datasource|generator|model|enum)\s+[A-Za-z_]/m.test(trimmed) && !/\bCREATE\s+TABLE\b/i.test(trimmed)) {
    return inferOntologyFromPrisma(content, options);
  }
  return inferOntologyFromSql(content, options);
}

export function lintOntology(spec) {
  const diagnostics = spec?.diagnostics || [];
  const errors = diagnostics.filter((d) => d.severity === 'error');
  const warnings = diagnostics.filter((d) => d.severity === 'warn');
  const info = diagnostics.filter((d) => d.severity === 'info');
  return {
    agentReadinessScore: spec?.summary?.agentReadinessScore ?? 0,
    passed: errors.length === 0,
    counts: {
      errors: errors.length,
      warnings: warnings.length,
      info: info.length,
    },
    diagnostics,
  };
}

export {
  ONTOLOGY_SCHEMA_URL,
  PACKAGE_VERSION,
  SAMPLE_ERP_SQL,
  buildOntology,
  parseSqlSchema,
  parsePrismaSchema,
  parseOpenApiSchema,
  emitMcpTools,
  emitMermaid,
  emitTypeScript,
  emitMarkdown,
  diffOntologies,
};
