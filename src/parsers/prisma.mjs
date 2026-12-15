/**
 * Zero-dependency Prisma schema (.prisma) parser.
 * Extracts models, enums, @id / @@id, @unique, @map / @@map,
 * multi-role @relation(name, fields: [...], references: [...]), and /// doc comments.
 */

import { toSnakeCase } from '../utils.mjs';

const PRISMA_SCALARS = new Set([
  'String',
  'Boolean',
  'Int',
  'BigInt',
  'Float',
  'Decimal',
  'DateTime',
  'Json',
  'Bytes',
]);

function mapPrismaType(baseType) {
  switch (baseType) {
    case 'Int':
      return 'INTEGER';
    case 'BigInt':
      return 'BIGINT';
    case 'Float':
      return 'DOUBLE PRECISION';
    case 'Decimal':
      return 'DECIMAL';
    case 'Boolean':
      return 'BOOLEAN';
    case 'DateTime':
      return 'TIMESTAMP';
    case 'Json':
      return 'JSONB';
    case 'Bytes':
      return 'BYTEA';
    case 'String':
    default:
      return 'VARCHAR';
  }
}

export function parsePrismaSchema(source) {
  const lines = String(source || '').split(/\r?\n/);

  // 1. Parse enums
  const enums = new Map();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    const enumStart = line.match(/^enum\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/);
    if (enumStart) {
      const enumName = enumStart[1];
      const vals = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('}')) {
        const vLine = lines[i].replace(/\/\/.*$/, '').trim();
        const vm = vLine.match(/^([A-Za-z_][A-Za-z0-9_]*)/);
        if (vm && !vLine.startsWith('@')) vals.push(vm[1]);
        i += 1;
      }
      enums.set(enumName, vals);
    }
    i += 1;
  }

  // 2. Parse models
  const tables = [];
  let pendingDoc = [];
  i = 0;
  while (i < lines.length) {
    const raw = lines[i].trim();
    if (raw.startsWith('///')) {
      pendingDoc.push(raw.replace(/^\/\/\/\s?/, ''));
      i += 1;
      continue;
    }

    const modelStart = raw.match(/^model\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/);
    if (!modelStart) {
      if (raw && !raw.startsWith('//')) pendingDoc = [];
      i += 1;
      continue;
    }

    const modelName = modelStart[1];
    const modelDescription = pendingDoc.length > 0 ? pendingDoc.join(' ') : null;
    pendingDoc = [];

    const columns = [];
    const primaryKey = [];
    const foreignKeys = [];
    let mappedTableName = null;
    let fieldDoc = [];

    i += 1;
    while (i < lines.length && !lines[i].trim().startsWith('}')) {
      const fRaw = lines[i].trim();
      if (fRaw.startsWith('///')) {
        fieldDoc.push(fRaw.replace(/^\/\/\/\s?/, ''));
        i += 1;
        continue;
      }

      const fLine = fRaw.replace(/\/\/.*$/, '').trim();
      if (!fLine) {
        fieldDoc = [];
        i += 1;
        continue;
      }

      // Model-level attributes
      if (fLine.startsWith('@@')) {
        const mapMatch = fLine.match(/@@map\s*\(\s*"([^"]+)"\s*\)/);
        if (mapMatch) mappedTableName = mapMatch[1];

        const idMatch = fLine.match(/@@id\s*\(\s*\[([^\]]+)\]/);
        if (idMatch) {
          for (const col of idMatch[1].split(',').map((s) => s.trim()).filter(Boolean)) {
            if (!primaryKey.includes(col)) primaryKey.push(col);
          }
        }
        fieldDoc = [];
        i += 1;
        continue;
      }

      // Field declaration: fieldName Type[?|\[\]] @attrs...
      const fieldMatch = fLine.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)(\[\]|\?)?(.*)$/);
      if (!fieldMatch) {
        fieldDoc = [];
        i += 1;
        continue;
      }

      const fieldName = fieldMatch[1];
      const baseType = fieldMatch[2];
      const modifier = fieldMatch[3] || '';
      const attrs = fieldMatch[4] || '';
      const desc = fieldDoc.length > 0 ? fieldDoc.join(' ') : null;
      fieldDoc = [];

      // Relation field with @relation(fields: [...], references: [...])
      const relMatch = attrs.match(/@relation\s*\(([^)]+)\)/);
      if (relMatch) {
        const relBody = relMatch[1];
        const fieldsMatch = relBody.match(/fields\s*:\s*\[([^\]]+)\]/);
        const refsMatch = relBody.match(/references\s*:\s*\[([^\]]+)\]/);
        const relNameMatch = relBody.match(/(?:name\s*:\s*)?"([^"]+)"/);

        if (fieldsMatch && refsMatch) {
          const srcCols = fieldsMatch[1].split(',').map((s) => s.trim()).filter(Boolean);
          const tgtCols = refsMatch[1].split(',').map((s) => s.trim()).filter(Boolean);
          foreignKeys.push({
            constraintName: relNameMatch ? relNameMatch[1] : fieldName,
            columns: srcCols,
            column: srcCols[0],
            targetTable: baseType,
            targetColumns: tgtCols,
            targetColumn: tgtCols[0],
            explicitRoleName: fieldName,
            declaredConstraint: true,
          });
        }
        i += 1;
        continue;
      }

      // Skip reverse relation lists or non-scalar model references without @relation
      const isEnum = enums.has(baseType);
      const isScalar = PRISMA_SCALARS.has(baseType);
      if (!isScalar && !isEnum) {
        i += 1;
        continue;
      }

      const colMapMatch = attrs.match(/@map\s*\(\s*"([^"]+)"\s*\)/);
      const colName = colMapMatch ? colMapMatch[1] : fieldName;
      const isId = /@id\b/.test(attrs);
      const isUnique = /@unique\b/.test(attrs) || isId;
      const nullable = modifier === '?' && !isId;
      if (isId && !primaryKey.includes(colName)) primaryKey.push(colName);

      columns.push({
        column: colName,
        propertyName: fieldName,
        type: isEnum ? `ENUM(${baseType})` : mapPrismaType(baseType),
        nullable,
        unique: isUnique,
        description: desc,
        enumValues: isEnum ? enums.get(baseType) : null,
      });

      i += 1;
    }

    // Remap Prisma model field names in FK/PK to @map column names if needed
    const fieldToCol = new Map(columns.map((c) => [c.propertyName, c.column]));
    const resolvedPk = primaryKey.map((p) => fieldToCol.get(p) || p);
    for (const fk of foreignKeys) {
      fk.columns = fk.columns.map((c) => fieldToCol.get(c) || c);
      fk.column = fk.columns[0];
    }

    tables.push({
      name: mappedTableName || toSnakeCase(modelName),
      modelName,
      schema: null,
      description: modelDescription,
      primaryKey: resolvedPk,
      columns,
      foreignKeys,
    });

    i += 1;
  }

  // Resolve targetTable from Prisma modelName to mapped table name
  const modelToTable = new Map(tables.map((t) => [t.modelName, t.name]));
  for (const t of tables) {
    for (const fk of t.foreignKeys) {
      if (modelToTable.has(fk.targetTable)) {
        fk.targetTable = modelToTable.get(fk.targetTable);
      }
    }
  }

  return {
    dialect: 'prisma',
    tables,
  };
}
