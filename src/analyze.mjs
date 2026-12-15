/**
 * Core Operational Ontology analyzer & agent-readiness linter.
 * Transforms parsed SQL / Prisma / OpenAPI tables into typed ObjectTypes,
 * multi-role bidirectional LinkTypes, Interfaces, governed ActionTypes,
 * PII/secret classifications, and deterministic lint diagnostics.
 */

import {
  normalizeType,
  singularize,
  toCamelCase,
  toPascalCase,
  toSnakeCase,
} from './utils.mjs';

export const ONTOLOGY_SCHEMA_URL = 'https://ontoloji.org/schemas/auto-ontology/v0.2';
export const PACKAGE_VERSION = '0.2.0';

const SECRET_RE = /(?:^|_)(password|passwd|pwd_hash|secret|api_key|apikey|access_token|refresh_token|auth_token|private_key|client_secret|signing_key|webhook_secret|session_token|credential)(?:$|_)/i;
const PII_RE = /(?:^|_)(email|e_mail|phone|mobile|tel|telephone|ssn|social_security|tckn|tc_kimlik|national_id|passport|iban|swift|bic|bank_account|routing_number|card_number|credit_card|cvv|tax_id|tax_number|vkn|vat_number|birth_date|dob|home_address|street_address|billing_address|shipping_address)(?:$|_)/i;
const FINANCIAL_RESTRICTED_RE = /(?:^|_)(unit_cost|cost_price|purchase_cost|landed_cost|margin|profit_margin|gross_margin|salary|wage|compensation|payroll|credit_limit|net_balance|account_balance)(?:$|_)/i;

const AUDIT_TABLE_RE = /(?:^|_)(audit_log|audit_logs|audit_trail|event_log|activity_log|change_log|history|access_log)s?$/i;
const FINANCE_TABLE_RE = /(?:^|_)(invoice|invoices|ledger|journal|payment|payments|gl_|voucher|credit_note|debit_note|tax|billing|payroll|transaction|transactions|receivable|payable|fatura|cari)s?/i;
const INVENTORY_TABLE_RE = /(?:^|_)(stock|inventory|warehouse|warehouses|shipment|shipments|delivery|dispatch|waybill|irsaliye|bom|work_order|production|lot|serial|bin|sku|movement|movements)s?/i;
const COMMERCIAL_TABLE_RE = /(?:^|_)(order|orders|sales_order|purchase_order|quote|quotes|contract|contracts|cart|subscription|subscriptions|opportunity|deal|deals|account|accounts|customer|customers|vendor|vendors|supplier|suppliers)s?/i;
const IDENTITY_TABLE_RE = /(?:^|_)(user|users|role|roles|permission|permissions|api_key|api_keys|session|sessions|auth|credential|tenant|tenants|org|organization)s?$/i;

function classifySensitivity(colName) {
  if (SECRET_RE.test(colName)) return 'secret';
  if (PII_RE.test(colName)) return 'pii';
  if (FINANCIAL_RESTRICTED_RE.test(colName)) return 'financial_restricted';
  return null;
}

function classifyDomain(tableName) {
  if (AUDIT_TABLE_RE.test(tableName)) return 'audit';
  if (FINANCE_TABLE_RE.test(tableName)) return 'finance';
  if (INVENTORY_TABLE_RE.test(tableName)) return 'inventory';
  if (IDENTITY_TABLE_RE.test(tableName)) return 'identity';
  if (COMMERCIAL_TABLE_RE.test(tableName)) return 'commercial';
  return 'operational';
}

function riskTierForDomain(domainClass) {
  if (domainClass === 'finance' || domainClass === 'inventory' || domainClass === 'identity') {
    return 'high';
  }
  if (domainClass === 'commercial') return 'medium';
  return 'low';
}

function deriveRoleBase(fk) {
  if (fk.explicitRoleName) return fk.explicitRoleName;
  const col = fk.column || '';
  const stripped = col.replace(/_?(id|ref|fk|key|code)$/i, '');
  return stripped || fk.targetTable;
}

function findImplicitTargetTable(colName, tableIndex, ownTableLower) {
  const lower = colName.toLowerCase();
  if (lower === 'id' || lower === 'uuid') return null;

  // Match *_id, *_ref, *_fk, or ERP-style *ref (e.g. clientref -> client/clients)
  const suffixMatch = lower.match(/^(.+?)(?:_id|_ref|_fk|ref)$/);
  if (!suffixMatch) return null;

  const stem = suffixMatch[1].replace(/_+$/, '');
  if (!stem || stem.length < 2) return null;

  // Try exact stem, singularized stem, and trailing token segments (e.g., bill_to_account -> account)
  const candidates = [stem, singularize(stem)];
  const parts = stem.split('_').filter(Boolean);
  if (parts.length > 1) {
    const tail = parts[parts.length - 1];
    candidates.push(tail, singularize(tail));
    if (parts.length > 2) {
      const tail2 = parts.slice(-2).join('_');
      candidates.push(tail2, singularize(tail2));
    }
  }

  for (const cand of candidates) {
    const match = tableIndex.get(cand);
    if (match && match.name.toLowerCase() !== ownTableLower) {
      return match;
    }
  }
  return null;
}

function detectInterfaces(objectTypes) {
  const specs = [
    {
      name: 'Auditable',
      description: 'Records creation and modification timestamps for lineage tracking.',
      requiredAnySets: [
        ['created_at', 'createdat', 'created_on'],
        ['updated_at', 'updatedat', 'modified_at', 'updated_on'],
      ],
    },
    {
      name: 'SoftDeletable',
      description: 'Supports logical deletion rather than destructive row removal.',
      requiredAnySets: [['deleted_at', 'deletedat', 'is_deleted', 'archived_at']],
    },
    {
      name: 'TenantScoped',
      description: 'Partitioned by tenant, organization, or legal entity boundary.',
      requiredAnySets: [['tenant_id', 'org_id', 'organization_id', 'company_id', 'firm_nr', 'workspace_id']],
    },
    {
      name: 'StatefulWorkflow',
      description: 'Exposes an explicit lifecycle state or status field for governed transitions.',
      requiredAnySets: [['status', 'state', 'workflow_status', 'approval_status']],
    },
    {
      name: 'MonetaryRecord',
      description: 'Carries currency-denominated financial amounts requiring deterministic server-side math.',
      requiredAnySets: [
        ['currency', 'currency_code', 'curr'],
        ['amount', 'total', 'total_amount', 'net_total', 'gross_total', 'subtotal', 'price', 'unit_price'],
      ],
    },
  ];

  const interfaces = [];
  for (const spec of specs) {
    const implementing = [];
    for (const obj of objectTypes) {
      const colNames = new Set(obj.properties.map((p) => p.column.toLowerCase()));
      const matchesAll = spec.requiredAnySets.every((group) =>
        group.some((candidate) => colNames.has(candidate)),
      );
      if (matchesAll) {
        implementing.push(obj.name);
        if (!obj.interfaces.includes(spec.name)) obj.interfaces.push(spec.name);
      }
    }
    if (implementing.length > 0) {
      interfaces.push({
        name: spec.name,
        description: spec.description,
        implementedBy: implementing,
      });
    }
  }
  return interfaces;
}

/**
 * Analyze parsed tables into a full Operational Ontology specification.
 * @param {{ dialect: string, tables: Array<any> }} parsed
 * @param {{ ontologyVersion?: string, sourceDialect?: string, inferImplicitLinks?: boolean }} [options]
 */
export function buildOntology(parsed, options = {}) {
  const inferImplicitLinks = options.inferImplicitLinks !== false;
  const tables = Array.isArray(parsed?.tables) ? parsed.tables : [];

  // Index tables by lowercase exact name and singularized name for implicit FK matching
  const tableIndex = new Map();
  for (const t of tables) {
    const lower = t.name.toLowerCase();
    tableIndex.set(lower, t);
    const sing = singularize(lower);
    if (!tableIndex.has(sing)) tableIndex.set(sing, t);
    if (t.modelName) {
      const mLower = t.modelName.toLowerCase();
      if (!tableIndex.has(mLower)) tableIndex.set(mLower, t);
    }
  }

  const objectTypes = [];
  const linkTypes = [];
  const actionTypes = [];
  const diagnostics = [];

  for (const table of tables) {
    const tableName = table.name;
    const objectName = table.modelName || toPascalCase(tableName);
    const domainClass = classifyDomain(tableName);
    const riskTier = riskTierForDomain(domainClass);

    const properties = [];
    const sensitiveProperties = [];

    for (const col of table.columns || []) {
      const norm = normalizeType(col.type);
      const sensitivity = classifySensitivity(col.column);
      const propName = col.propertyName || toCamelCase(col.column);

      const prop = {
        name: propName,
        column: col.column,
        type: col.type,
        semanticType: norm.semanticType,
        nullable: Boolean(col.nullable),
      };

      if (col.unique) prop.unique = true;
      if (col.description) prop.description = col.description;
      if (col.enumValues && col.enumValues.length > 0) prop.enumValues = col.enumValues;
      if (sensitivity) {
        prop.sensitivity = sensitivity;
        prop.maskingRecommended = true;
        sensitiveProperties.push(prop);
      }

      properties.push(prop);
    }

    // Collect explicit FKs + optionally detect undeclared implicit FKs
    const declaredFkCols = new Set(
      (table.foreignKeys || []).map((fk) => fk.column.toLowerCase()),
    );
    const allFks = [...(table.foreignKeys || [])];

    if (inferImplicitLinks) {
      for (const col of table.columns || []) {
        const colLower = col.column.toLowerCase();
        if (declaredFkCols.has(colLower)) continue;
        const target = findImplicitTargetTable(col.column, tableIndex, tableName.toLowerCase());
        if (target) {
          const targetPk = target.primaryKey?.[0] || 'id';
          allFks.push({
            constraintName: null,
            columns: [col.column],
            column: col.column,
            targetTable: target.name,
            targetColumns: [targetPk],
            targetColumn: targetPk,
            declaredConstraint: false,
            confidence: 'inferred_from_naming',
          });
          diagnostics.push({
            code: 'undeclared-foreign-key',
            severity: 'warn',
            objectType: objectName,
            property: col.column,
            message: `Column "${tableName}.${col.column}" matches "${target.name}.${targetPk}" by naming convention but has no declared FOREIGN KEY constraint.`,
            remediation:
              'Declare an explicit LinkType in your ontology (or add a DB foreign key) so AI agents never guess join paths.',
            docsUrl: 'https://naditu.com/ontology',
          });
        }
      }
    }

    // Join-table detection: >=2 FKs and most non-PK/timestamp columns are FKs
    const fkColSet = new Set(allFks.map((f) => f.column.toLowerCase()));
    const nonMetaNonFkCols = properties.filter((p) => {
      const c = p.column.toLowerCase();
      if (fkColSet.has(c)) return false;
      if ((table.primaryKey || []).some((pk) => pk.toLowerCase() === c)) return false;
      if (/^(created_at|updated_at|deleted_at|id|uuid)$/.test(c)) return false;
      return true;
    });
    const isJoinTable = allFks.length >= 2 && nonMetaNonFkCols.length <= 2;

    const obj = {
      name: objectName,
      sourceTable: tableName,
      ...(table.schema ? { sourceSchema: table.schema } : {}),
      ...(table.description ? { description: table.description } : {}),
      domainClass,
      riskTier,
      isJoinTable,
      primaryKey: table.primaryKey || [],
      interfaces: [],
      properties,
    };

    objectTypes.push(obj);

    // Emit LinkTypes preserving every FK distinctly (multi-role safe)
    const usedForwardNames = new Set();
    for (const fk of allFks) {
      const targetRec = tableIndex.get(fk.targetTable.toLowerCase());
      const targetObject = targetRec?.modelName || toPascalCase(fk.targetTable);
      const roleBase = deriveRoleBase(fk);
      let forwardRole = toCamelCase(roleBase);
      if (usedForwardNames.has(forwardRole)) {
        forwardRole = toCamelCase(`${roleBase}_${fk.targetTable}`);
      }
      usedForwardNames.add(forwardRole);

      const reverseRole = `${toCamelCase(tableName)}By${toPascalCase(roleBase)}`;
      const joinClauses =
        Array.isArray(fk.columns) && fk.columns.length > 1
          ? fk.columns
              .map((c, idx) => `${tableName}.${c} = ${fk.targetTable}.${fk.targetColumns?.[idx] || fk.targetColumn}`)
              .join(' AND ')
          : `${tableName}.${fk.column} = ${fk.targetTable}.${fk.targetColumn}`;

      linkTypes.push({
        id: `${toSnakeCase(tableName)}_${toSnakeCase(fk.column)}_to_${toSnakeCase(fk.targetTable)}`,
        sourceObject: objectName,
        targetObject,
        forwardApiName: forwardRole,
        reverseApiName: reverseRole,
        join: joinClauses,
        declaredConstraint: fk.declaredConstraint !== false,
        confidence: fk.confidence || 'declared_fk',
        multiRoleSafe: true,
      });
    }

    // Emit governed ActionTypes
    const isAudit = domainClass === 'audit';
    if (isAudit) {
      diagnostics.push({
        code: 'audit-table-read-only',
        severity: 'info',
        objectType: objectName,
        property: null,
        message: `"${tableName}" classified as append-only audit log; no mutating update ActionType generated.`,
        remediation: 'Expose audit tables as read-only inspection resources only.',
      });
    } else {
      const hasEtagCol = properties.some((p) =>
        /^(version|row_version|etag|updated_at|updatedat|lock_version|xmin)$/i.test(p.column),
      );

      actionTypes.push({
        name: `update_${toSnakeCase(tableName)}`,
        operation: 'update',
        targetObject: objectName,
        riskTier,
        lifecycle: 'DRAFT_STAGED -> PENDING_HUMAN_EVALUATION -> COMMITTED',
        requiresIdempotencyKey: true,
        requiresIfMatchEtag: true,
        optimisticConcurrencyColumn: hasEtagCol
          ? properties.find((p) =>
              /^(version|row_version|etag|updated_at|updatedat|lock_version|xmin)$/i.test(p.column),
            )?.column
          : null,
        humanApprovalGate:
          riskTier === 'high'
            ? 'REQUIRED_FOR_PRODUCTION_WRITES'
            : 'RECOMMENDED_FOR_PRODUCTION_WRITES',
      });

      if ((riskTier === 'high' || riskTier === 'medium') && !hasEtagCol) {
        diagnostics.push({
          code: 'missing-concurrency-column',
          severity: 'warn',
          objectType: objectName,
          property: null,
          message: `Mutable ${domainClass} table "${tableName}" has no version/etag/updated_at column for optimistic concurrency.`,
          remediation:
            'Add a row version or updated_at column and enforce If-Match ETag checks on agent writes to prevent lost updates.',
          docsUrl: 'https://naditu.com/security',
        });
      }

      // If table has an explicit status/state enum, also expose a governed state transition action
      const statusEnumProp = properties.find(
        (p) =>
          /^(status|state|workflow_status|approval_status)$/i.test(p.column) &&
          Array.isArray(p.enumValues) &&
          p.enumValues.length > 0,
      );
      if (statusEnumProp) {
        actionTypes.push({
          name: `transition_${toSnakeCase(tableName)}_status`,
          operation: 'transition',
          targetObject: objectName,
          statusProperty: statusEnumProp.name,
          allowedStates: statusEnumProp.enumValues,
          riskTier: 'high',
          lifecycle: 'DRAFT_STAGED -> PENDING_HUMAN_EVALUATION -> COMMITTED',
          requiresIdempotencyKey: true,
          requiresIfMatchEtag: true,
          humanApprovalGate: 'REQUIRED_FOR_PRODUCTION_WRITES',
        });
      }
    }

    // Lint checks per table
    if ((table.primaryKey || []).length === 0) {
      diagnostics.push({
        code: 'missing-primary-key',
        severity: 'error',
        objectType: objectName,
        property: null,
        message: `Table "${tableName}" has no PRIMARY KEY. AI agents cannot address or verify rows deterministically.`,
        remediation: 'Define a stable primary key before exposing this ObjectType to MCP tools.',
        docsUrl: 'https://naditu.com/ontology',
      });
    }

    for (const sp of sensitiveProperties) {
      diagnostics.push({
        code: sp.sensitivity === 'secret' ? 'secret-column-exposed' : 'sensitive-column-detected',
        severity: sp.sensitivity === 'secret' ? 'error' : 'warn',
        objectType: objectName,
        property: sp.column,
        message:
          sp.sensitivity === 'secret'
            ? `Credential/secret column "${tableName}.${sp.column}" must be excluded from agent tool projections.`
            : `Sensitive (${sp.sensitivity}) column "${tableName}.${sp.column}" requires deterministic server-side masking or RBAC before agent exposure.`,
        remediation:
          sp.sensitivity === 'secret'
            ? 'Drop this column from the ontology projection completely; never rely on prompt rules to hide secrets.'
            : 'Enforce role-scoped masking in deterministic middleware (never in system prompts).',
        docsUrl: 'https://naditu.com/security',
      });
    }
  }

  // Flag multi-role pairs (2+ distinct LinkTypes between the same sourceObject -> targetObject pair)
  const pairCounts = new Map();
  for (const l of linkTypes) {
    const pairKey = `${l.sourceObject}->${l.targetObject}`;
    pairCounts.set(pairKey, (pairCounts.get(pairKey) || 0) + 1);
  }
  const multiRolePairs = [];
  for (const [pairKey, count] of pairCounts.entries()) {
    if (count > 1) {
      multiRolePairs.push(pairKey);
      const linksForPair = linkTypes.filter((l) => `${l.sourceObject}->${l.targetObject}` === pairKey);
      for (const l of linksForPair) l.multiRolePair = true;
      diagnostics.push({
        code: 'multi-role-link-preserved',
        severity: 'info',
        objectType: linksForPair[0].sourceObject,
        property: null,
        message: `Preserved ${count} distinct multi-role LinkTypes for ${pairKey} (${linksForPair
          .map((l) => l.forwardApiName)
          .join(', ')}). Naive single-edge crawlers collapse these.`,
        remediation: 'Keep explicit role names in MCP traversal tools so agents never confuse roles (e.g., billTo vs shipTo).',
      });
    }
  }

  // Interfaces
  const interfaces = detectInterfaces(objectTypes);

  // Compute Agent-Readiness Score (0 - 100)
  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warnCount = diagnostics.filter((d) => d.severity === 'warn').length;
  const infoCount = diagnostics.filter((d) => d.severity === 'info').length;
  const documentedObjects = objectTypes.filter((o) => Boolean(o.description)).length;

  let score = 100;
  score -= errorCount * 18;
  score -= warnCount * 6;
  if (objectTypes.length > 0 && documentedObjects === 0) {
    score -= 5;
    diagnostics.push({
      code: 'missing-table-descriptions',
      severity: 'info',
      objectType: null,
      property: null,
      message: 'No table descriptions found (COMMENT ON TABLE / Prisma /// docs).',
      remediation: 'Add short business descriptions to tables and key columns to cut LLM semantic ambiguity.',
    });
  }
  const agentReadinessScore = Math.max(0, Math.min(100, score));

  const sensitiveCount = objectTypes.reduce(
    (sum, o) => sum + o.properties.filter((p) => Boolean(p.sensitivity)).length,
    0,
  );

  return {
    schema: ONTOLOGY_SCHEMA_URL,
    ontologyVersion: options.ontologyVersion || PACKAGE_VERSION,
    sourceDialect: options.sourceDialect || parsed?.dialect || 'sql-ddl',
    generatedAt: new Date().toISOString(),
    generator: {
      name: 'auto-ontology',
      version: PACKAGE_VERSION,
      runtimePlatform: 'https://naditu.com/ontology',
      referenceDocs: 'https://ontoloji.org',
    },
    summary: {
      objectTypes: objectTypes.length,
      linkTypes: linkTypes.length,
      actionTypes: actionTypes.length,
      interfaces: interfaces.length,
      multiRolePairs: multiRolePairs.length,
      sensitiveColumns: sensitiveCount,
      agentReadinessScore,
      diagnostics: {
        errors: errorCount,
        warnings: warnCount,
        info: infoCount,
      },
    },
    interfaces,
    objectTypes,
    linkTypes,
    actionTypes,
    diagnostics,
  };
}
