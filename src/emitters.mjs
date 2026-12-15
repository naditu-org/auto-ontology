/**
 * Artifact emitters for auto-ontology:
 * - emitMcpTools(spec): Ready-to-use Model Context Protocol (MCP) tool definitions
 * - emitMermaid(spec): Mermaid erDiagram preserving multi-role LinkType labels
 * - emitTypeScript(spec): Strict TypeScript types for ObjectTypes & governed ActionTypes
 * - emitMarkdown(spec): Human-readable Ontology & Agent-Readiness Audit report
 */

import { normalizeType, toSnakeCase } from './utils.mjs';

/**
 * Generate MCP tool manifest (read-only lookup, search, multi-role link traversal,
 * and staged draft-write proposal tools with idempotency_key + if_match_etag).
 * Automatically excludes columns tagged sensitivity="secret".
 */
export function emitMcpTools(spec) {
  const tools = [];

  for (const obj of spec.objectTypes || []) {
    const snake = toSnakeCase(obj.sourceTable || obj.name);
    const pkCols = obj.primaryKey?.length > 0 ? obj.primaryKey : ['id'];

    // 1. Deterministic get_<object>
    const pkProps = {};
    for (const pk of pkCols) {
      const prop = obj.properties.find((p) => p.column === pk);
      const norm = normalizeType(prop?.type);
      pkProps[pk] = {
        type: norm.jsonType,
        ...(norm.format ? { format: norm.format } : {}),
        description: prop?.description || `Primary key "${pk}" for ${obj.name}.`,
      };
    }

    tools.push({
      name: `get_${snake}`,
      description: `Fetch a single ${obj.name} record by primary key.${
        obj.description ? ` ${obj.description}` : ''
      } Secret columns are excluded; sensitive fields require server-side masking.`,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: pkProps,
        required: pkCols,
      },
    });

    // 2. Bounded search_<object>
    const filterProps = {
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 100,
        default: 25,
        description: 'Maximum rows returned per call (bounded to protect context windows).',
      },
      cursor: {
        type: 'string',
        description: 'Opaque pagination cursor from a previous call.',
      },
    };

    for (const prop of obj.properties) {
      if (prop.sensitivity === 'secret') continue;
      const norm = normalizeType(prop.type);
      if (prop.enumValues && prop.enumValues.length > 0) {
        filterProps[prop.name] = {
          type: 'string',
          enum: prop.enumValues,
          description: prop.description || `Filter by ${prop.column}.`,
        };
      } else if (prop.unique || /_(id|code|number|no|ref)$/i.test(prop.column)) {
        filterProps[prop.name] = {
          type: norm.jsonType,
          description: prop.description || `Exact match filter on ${prop.column}.`,
        };
      }
    }

    tools.push({
      name: `search_${snake}`,
      description: `Search ${obj.name} records with bounded pagination and typed filters.`,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: filterProps,
      },
    });
  }

  // 3. Explicit multi-role LinkType traversal tools
  const seenTraverseNames = new Set();
  for (const link of spec.linkTypes || []) {
    const baseName = `traverse_${toSnakeCase(link.sourceObject)}_${toSnakeCase(link.forwardApiName)}`;
    const toolName = seenTraverseNames.has(baseName)
      ? `${baseName}_to_${toSnakeCase(link.targetObject)}`
      : baseName;
    seenTraverseNames.add(toolName);

    tools.push({
      name: toolName,
      description: `Traverse the "${link.forwardApiName}" LinkType from ${link.sourceObject} to ${link.targetObject} (${link.join}). Preserves multi-role semantics.`,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          source_id: {
            type: 'string',
            description: `Primary key of the source ${link.sourceObject}.`,
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
            default: 25,
          },
        },
        required: ['source_id'],
      },
    });
  }

  // 4. Governed draft-write proposal tools (never blind direct SQL mutation)
  for (const action of spec.actionTypes || []) {
    const obj = (spec.objectTypes || []).find((o) => o.name === action.targetObject);
    if (!obj) continue;

    const patchProps = {};
    if (action.operation === 'transition' && action.statusProperty) {
      patchProps[action.statusProperty] = {
        type: 'string',
        enum: action.allowedStates,
        description: `Target lifecycle state for ${obj.name}.`,
      };
    } else {
      for (const prop of obj.properties) {
        if (prop.sensitivity === 'secret') continue;
        if (obj.primaryKey.includes(prop.column)) continue;
        const norm = normalizeType(prop.type);
        patchProps[prop.name] = {
          type: norm.jsonType,
          ...(prop.enumValues ? { enum: prop.enumValues } : {}),
          ...(norm.format ? { format: norm.format } : {}),
          ...(prop.description ? { description: prop.description } : {}),
        };
      }
    }

    tools.push({
      name: `propose_${action.name}`,
      description: `Stage a governed ${action.operation} draft on ${obj.name} (${action.lifecycle}). Requires idempotency_key, if_match_etag, and human approval before production commit.`,
      annotations: {
        readOnlyHint: false,
        destructiveHint: action.riskTier === 'high',
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          target_id: {
            type: 'string',
            description: `Primary key of the ${obj.name} record to stage.`,
          },
          idempotency_key: {
            type: 'string',
            minLength: 8,
            description: 'Unique caller-generated key preventing duplicate side effects on retry.',
          },
          if_match_etag: {
            type: 'string',
            description: 'Expected ETag / row version from the latest read to prevent lost updates.',
          },
          reason: {
            type: 'string',
            minLength: 5,
            description: 'Audit justification displayed to the human approver.',
          },
          patch: {
            type: 'object',
            additionalProperties: false,
            properties: patchProps,
          },
        },
        required: ['target_id', 'idempotency_key', 'if_match_etag', 'reason', 'patch'],
      },
    });
  }

  return {
    schema: 'https://ontoloji.org/schemas/auto-ontology-mcp/v0.2',
    generatedAt: new Date().toISOString(),
    _meta: {
      generator: `auto-ontology@${spec.generator?.version || '0.2.0'}`,
      note: 'Static MCP tool definitions inferred from schema. For live ERP execution with RBAC, deterministic PII masking, staged approval gates, and audit logs, see https://naditu.com/ontology',
      connectors: 'https://naditu.com/connectors',
      security: 'https://naditu.com/security',
    },
    summary: {
      totalTools: tools.length,
      readTools: tools.filter((t) => t.annotations.readOnlyHint).length,
      stagedWriteTools: tools.filter((t) => !t.annotations.readOnlyHint).length,
    },
    tools,
  };
}

/**
 * Emit a Mermaid erDiagram preserving every multi-role LinkType label.
 */
export function emitMermaid(spec) {
  const lines = ['erDiagram'];

  for (const obj of spec.objectTypes || []) {
    lines.push(`  ${obj.name} {`);
    for (const prop of obj.properties || []) {
      const cleanType = String(prop.semanticType || 'string').replace(/[^A-Za-z0-9_]/g, '_');
      const flags = [];
      if (obj.primaryKey?.includes(prop.column)) flags.push('PK');
      if (prop.unique && !obj.primaryKey?.includes(prop.column)) flags.push('UK');
      const tags = [];
      if (prop.sensitivity) tags.push(prop.sensitivity.toUpperCase());
      if (prop.enumValues) tags.push(`enum(${prop.enumValues.length})`);
      const flagStr = flags.length > 0 ? ` ${flags.join(',')}` : '';
      const commentStr = tags.length > 0 ? ` "${tags.join(' | ')}"` : '';
      lines.push(`    ${cleanType} ${prop.column}${flagStr}${commentStr}`);
    }
    lines.push('  }');
  }

  for (const link of spec.linkTypes || []) {
    const connector = link.declaredConstraint === false ? '}o..o|' : '}o--||';
    const label = link.declaredConstraint === false
      ? `${link.forwardApiName} (inferred)`
      : link.forwardApiName;
    lines.push(`  ${link.sourceObject} ${connector} ${link.targetObject} : "${label}"`);
  }

  return lines.join('\n') + '\n';
}

/**
 * Emit strict TypeScript interfaces for ObjectTypes, Links, and governed ActionTypes.
 */
export function emitTypeScript(spec) {
  const lines = [
    '/*',
    ` * Generated by auto-ontology v${spec.generator?.version || '0.2.0'}`,
    ` * Source dialect: ${spec.sourceDialect || 'sql-ddl'}`,
    ' * Production ERP runtime, RBAC & approval gates: https://naditu.com/ontology',
    ' */',
    '',
    'export interface GovernedActionEnvelope<TPatch> {',
    '  targetId: string;',
    '  idempotencyKey: string;',
    '  ifMatchEtag: string;',
    '  reason: string;',
    '  patch: TPatch;',
    '}',
    '',
  ];

  for (const obj of spec.objectTypes || []) {
    if (obj.description) {
      lines.push(`/** ${obj.description} */`);
    }
    lines.push(`export interface ${obj.name} {`);
    for (const prop of obj.properties || []) {
      if (prop.sensitivity === 'secret') {
        lines.push(`  // Excluded from agent projection (sensitivity: secret): ${prop.column}`);
        continue;
      }
      const norm = normalizeType(prop.type);
      const tsType =
        prop.enumValues && prop.enumValues.length > 0
          ? prop.enumValues.map((v) => JSON.stringify(v)).join(' | ')
          : norm.tsType;
      const opt = prop.nullable ? ' | null' : '';
      const comments = [];
      if (prop.description) comments.push(prop.description);
      if (prop.sensitivity) comments.push(`sensitivity: ${prop.sensitivity} (mask in code)`);
      if (comments.length > 0) {
        lines.push(`  /** ${comments.join(' | ')} */`);
      }
      lines.push(`  ${prop.name}: ${tsType}${opt};`);
    }
    lines.push('}');
    lines.push('');
  }

  if ((spec.actionTypes || []).length > 0) {
    lines.push('export type GovernedActionName =');
    spec.actionTypes.forEach((a, idx) => {
      const suffix = idx === spec.actionTypes.length - 1 ? ';' : '';
      lines.push(`  | ${JSON.stringify(a.name)}${suffix}`);
    });
    lines.push('');
  }

  if ((spec.linkTypes || []).length > 0) {
    lines.push('export const LINK_TYPES = [');
    for (const l of spec.linkTypes) {
      lines.push(
        `  { id: ${JSON.stringify(l.id)}, source: ${JSON.stringify(l.sourceObject)}, target: ${JSON.stringify(l.targetObject)}, forward: ${JSON.stringify(l.forwardApiName)}, reverse: ${JSON.stringify(l.reverseApiName)}, declared: ${l.declaredConstraint !== false} },`,
      );
    }
    lines.push('] as const;');
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Emit a human-readable Markdown Ontology & Agent-Readiness Report.
 */
export function emitMarkdown(spec) {
  const s = spec.summary || {};
  const lines = [
    '# Operational Ontology Report',
    '',
    `Generated by \`auto-ontology\` v${spec.generator?.version || '0.2.0'} (dialect: \`${spec.sourceDialect}\`).`,
    '',
    '## Summary',
    '',
    '| Metric | Value |',
    '| :--- | :--- |',
    `| ObjectTypes | ${s.objectTypes ?? 0} |`,
    `| LinkTypes (multi-role safe) | ${s.linkTypes ?? 0} (${s.multiRolePairs ?? 0} multi-role pairs) |`,
    `| Governed ActionTypes | ${s.actionTypes ?? 0} |`,
    `| Detected Interfaces | ${s.interfaces ?? 0} |`,
    `| Sensitive / PII / Secret Columns | ${s.sensitiveColumns ?? 0} |`,
    `| Agent-Readiness Score | **${s.agentReadinessScore ?? 0} / 100** |`,
    '',
  ];

  if ((spec.objectTypes || []).length > 0) {
    lines.push('## ObjectTypes', '');
    lines.push('| ObjectType | Source Table | Domain | Risk | Primary Key | Properties |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const obj of spec.objectTypes) {
      lines.push(
        `| \`${obj.name}\` | \`${obj.sourceTable}\` | ${obj.domainClass} | ${obj.riskTier} | ${
          obj.primaryKey?.length ? obj.primaryKey.map((k) => `\`${k}\``).join(', ') : '_missing_'
        } | ${obj.properties.length} |`,
      );
    }
    lines.push('');
  }

  if ((spec.linkTypes || []).length > 0) {
    lines.push('## Bidirectional LinkTypes', '');
    lines.push('| Source | Forward Role | Target | Reverse Role | Join | Source |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const l of spec.linkTypes) {
      lines.push(
        `| \`${l.sourceObject}\` | \`${l.forwardApiName}\` | \`${l.targetObject}\` | \`${l.reverseApiName}\` | \`${l.join}\` | ${
          l.declaredConstraint === false ? 'inferred' : 'declared FK'
        } |`,
      );
    }
    lines.push('');
  }

  if ((spec.diagnostics || []).length > 0) {
    lines.push('## Agent-Readiness Diagnostics', '');
    for (const d of spec.diagnostics) {
      const target = [d.objectType, d.property].filter(Boolean).join('.');
      lines.push(
        `- **[${d.severity.toUpperCase()}]** \`${d.code}\`${target ? ` (${target})` : ''}: ${d.message} _Fix:_ ${d.remediation}`,
      );
    }
    lines.push('');
  }

  lines.push('## Ontology Graph (Mermaid)', '');
  lines.push('```mermaid');
  lines.push(emitMermaid(spec).trimEnd());
  lines.push('```', '');

  lines.push('---', '');
  lines.push(
    'Static schema inference catches structure and risk at build time. To run this ontology live against production ERPs (SAP, Logo Tiger, Netsis, Nebim V3, Odoo, Oracle, Dynamics 365) with row-level RBAC, deterministic PII masking, `DRAFT -> APPROVAL -> COMMIT` write gates, and audit logs, see [Naditu Operational Ontology](https://naditu.com/ontology) ([Connectors](https://naditu.com/connectors) | [Security](https://naditu.com/security)).',
    '',
  );

  return lines.join('\n');
}
