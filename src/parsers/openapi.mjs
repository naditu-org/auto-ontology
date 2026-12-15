/**
 * Zero-dependency OpenAPI 3.x / JSON Schema parser.
 * Extracts ObjectTypes from components.schemas (or $defs/definitions)
 * and LinkTypes from $ref object / array-of-$ref relationships.
 */

import { toSnakeCase } from '../utils.mjs';

function extractRefTarget(refStr) {
  if (typeof refStr !== 'string') return null;
  const parts = refStr.split('/');
  return parts[parts.length - 1] || null;
}

function mapJsonSchemaType(prop) {
  if (!prop || typeof prop !== 'object') return 'VARCHAR';
  if (prop.format === 'uuid') return 'UUID';
  if (prop.format === 'date') return 'DATE';
  if (prop.format === 'date-time') return 'TIMESTAMP';
  if (prop.type === 'integer') return 'INTEGER';
  if (prop.type === 'number') return 'DECIMAL';
  if (prop.type === 'boolean') return 'BOOLEAN';
  if (prop.type === 'object' || prop.type === 'array') return 'JSONB';
  return 'VARCHAR';
}

export function parseOpenApiSchema(input) {
  const doc = typeof input === 'string' ? JSON.parse(input) : input;
  if (!doc || typeof doc !== 'object') {
    throw new Error('Invalid OpenAPI / JSON Schema input: expected a JSON object.');
  }

  const schemas = doc.components?.schemas || doc.$defs || doc.definitions || {};
  const tables = [];

  for (const [schemaName, def] of Object.entries(schemas)) {
    if (!def || typeof def !== 'object') continue;
    const props = def.properties || {};
    if (Object.keys(props).length === 0) continue;

    const requiredSet = new Set(Array.isArray(def.required) ? def.required : []);
    const columns = [];
    const primaryKey = [];
    const foreignKeys = [];

    for (const [propName, propDef] of Object.entries(props)) {
      if (!propDef || typeof propDef !== 'object') continue;

      const directRef = extractRefTarget(propDef.$ref);
      const arrayRef = propDef.type === 'array' ? extractRefTarget(propDef.items?.$ref) : null;
      const refTarget = directRef || arrayRef;

      if (refTarget && schemas[refTarget]) {
        const colName = toSnakeCase(propName);
        foreignKeys.push({
          constraintName: `ref_${schemaName}_${propName}`,
          columns: [colName],
          column: colName,
          targetTable: toSnakeCase(refTarget),
          targetColumns: ['id'],
          targetColumn: 'id',
          explicitRoleName: propName,
          declaredConstraint: true,
        });
        continue;
      }

      const colName = toSnakeCase(propName);
      const isId = propName === 'id' || propName === `${toSnakeCase(schemaName)}_id`;
      if (isId && !primaryKey.includes(colName)) primaryKey.push(colName);

      columns.push({
        column: colName,
        propertyName: propName,
        type: mapJsonSchemaType(propDef),
        nullable: !requiredSet.has(propName) || propDef.nullable === true,
        unique: isId,
        description: propDef.description || null,
        enumValues: Array.isArray(propDef.enum) ? propDef.enum.map(String) : null,
      });
    }

    tables.push({
      name: toSnakeCase(schemaName),
      modelName: schemaName,
      schema: null,
      description: def.description || null,
      primaryKey,
      columns,
      foreignKeys,
    });
  }

  return {
    dialect: doc.openapi ? `openapi-${doc.openapi}` : 'json-schema',
    tables,
  };
}
