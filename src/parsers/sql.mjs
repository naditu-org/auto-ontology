/**
 * Multi-dialect SQL DDL parser (PostgreSQL, MySQL, SQL Server / T-SQL, SQLite, Oracle).
 * Extracts tables, columns, primary keys, inline & ALTER TABLE foreign keys,
 * enum types, CHECK (IN ...) allowed values, and TABLE/COLUMN comments.
 */

import {
  cleanIdent,
  extractSchemaAndTable,
  readBalancedParens,
  splitTopLevelCommas,
  stripSqlComments,
  unescapeSqlString,
} from '../utils.mjs';

const MULTI_WORD_TYPES = [
  /^character\s+varying(?:\s*\([^)]*\))?/i,
  /^timestamp\s+(?:with|without)\s+time\s+zone(?:\s*\([^)]*\))?/i,
  /^time\s+(?:with|without)\s+time\s+zone(?:\s*\([^)]*\))?/i,
  /^double\s+precision/i,
  /^national\s+char(?:acter)?(?:\s+varying)?(?:\s*\([^)]*\))?/i,
  /^bit\s+varying(?:\s*\([^)]*\))?/i,
  /^enum\s*\(([^)]+)\)/i,
  /^set\s*\(([^)]+)\)/i,
];

function extractEnumList(rawList) {
  const values = [];
  const regex = /'((?:''|\\'|[^'])*)'/g;
  let m;
  while ((m = regex.exec(rawList)) !== null) {
    values.push(unescapeSqlString(m[1]));
  }
  return values;
}

function parseColumnType(afterCol) {
  const trimmed = afterCol.trim();
  for (const rx of MULTI_WORD_TYPES) {
    const m = trimmed.match(rx);
    if (m) {
      let dataType = m[0].trim();
      let rest = trimmed.slice(m[0].length).trim();
      let inlineEnum = null;
      if (/^enum\s*\(/i.test(dataType) && m[1]) {
        inlineEnum = extractEnumList(m[1]);
      }
      if (/^unsigned\b/i.test(rest)) {
        dataType += ' UNSIGNED';
        rest = rest.replace(/^unsigned\b/i, '').trim();
      }
      return { dataType, rest, inlineEnum };
    }
  }

  const m = trimmed.match(/^([A-Za-z0-9_."`\[\]]+(?:\s*\([^)]*\))?(?:\[\])?)(.*)$/s);
  if (!m) return null;
  let dataType = m[1].trim();
  let rest = (m[2] || '').trim();
  if (/^unsigned\b/i.test(rest)) {
    dataType += ' UNSIGNED';
    rest = rest.replace(/^unsigned\b/i, '').trim();
  }
  return { dataType, rest, inlineEnum: null };
}

function detectDialect(sql) {
  if (/\b(?:CREATE\s+TYPE\b|TIMESTAMPTZ|JSONB|BIGSERIAL|SERIAL|COMMENT\s+ON\s+(?:TABLE|COLUMN))\b/i.test(sql)) {
    return 'postgresql';
  }
  if (/\b(?:ENGINE\s*=|AUTO_INCREMENT)\b|`/i.test(sql)) {
    return 'mysql';
  }
  if (/\b(?:NVARCHAR|UNIQUEIDENTIFIER|DATETIME2|IDENTITY\s*\()\b|\[dbo\]\./i.test(sql)) {
    return 'mssql';
  }
  if (/\bAUTOINCREMENT\b/i.test(sql)) {
    return 'sqlite';
  }
  return 'sql-ddl';
}

export function parseSqlSchema(sql) {
  const cleaned = stripSqlComments(String(sql || ''));
  const dialect = detectDialect(cleaned);

  // 1. Parse PostgreSQL CREATE TYPE ... AS ENUM (...)
  const enums = new Map();
  const enumRegex = /CREATE\s+TYPE\s+([^\s(]+)\s+AS\s+ENUM\s*\(([\s\S]*?)\)\s*;/gi;
  let enumMatch;
  while ((enumMatch = enumRegex.exec(cleaned)) !== null) {
    const enumName = cleanIdent(enumMatch[1]).toLowerCase();
    enums.set(enumName, extractEnumList(enumMatch[2]));
  }

  // 2. Parse CREATE TABLE statements using balanced parentheses
  const tablesMap = new Map();
  const tableOrder = [];
  const createHeaderRegex = /CREATE\s+(?:TEMP(?:ORARY)?\s+|UNLOGGED\s+|GLOBAL\s+TEMPORARY\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([^\s(;]+)\s*\(/gi;

  let headerMatch;
  while ((headerMatch = createHeaderRegex.exec(cleaned)) !== null) {
    const rawTable = headerMatch[1];
    const openParenIdx = createHeaderRegex.lastIndex - 1;
    const balanced = readBalancedParens(cleaned, openParenIdx);
    if (!balanced) continue;

    // Advance regex past the table body
    createHeaderRegex.lastIndex = balanced.endIndex + 1;

    // Inspect trailing table options until ';' (for MySQL table COMMENT='...')
    const afterParen = cleaned.slice(balanced.endIndex + 1, balanced.endIndex + 300);
    const semiIdx = afterParen.indexOf(';');
    const tail = semiIdx !== -1 ? afterParen.slice(0, semiIdx) : afterParen;
    const tableCommentMatch = tail.match(/\bCOMMENT\s*=?\s*'((?:''|\\'|[^'])*)'/i);

    const { schema, table: tableName } = extractSchemaAndTable(rawTable);
    const key = tableName.toLowerCase();

    const columns = [];
    const primaryKey = [];
    const foreignKeys = [];
    const uniqueColumns = new Set();
    const tableChecks = [];

    const items = splitTopLevelCommas(balanced.body);

    for (const item of items) {
      const trimmed = item.trim();
      if (!trimmed) continue;

      // Table-level PRIMARY KEY
      const pkMatch = trimmed.match(/^(?:CONSTRAINT\s+[^\s]+\s+)?PRIMARY\s+KEY\s*(?:CLUSTERED|NONCLUSTERED)?\s*\(([^)]+)\)/i);
      if (pkMatch) {
        for (const col of pkMatch[1].split(',')) {
          const c = cleanIdent(col);
          if (c && !primaryKey.includes(c)) primaryKey.push(c);
        }
        continue;
      }

      // Table-level FOREIGN KEY
      const fkMatch = trimmed.match(
        /^(?:CONSTRAINT\s+([^\s]+)\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s+REFERENCES\s+([^\s(]+)\s*\(([^)]+)\)/i,
      );
      if (fkMatch) {
        const srcCols = fkMatch[2].split(',').map((c) => cleanIdent(c)).filter(Boolean);
        const tgtCols = fkMatch[4].split(',').map((c) => cleanIdent(c)).filter(Boolean);
        const { table: targetTable } = extractSchemaAndTable(fkMatch[3]);
        foreignKeys.push({
          constraintName: fkMatch[1] ? cleanIdent(fkMatch[1]) : null,
          columns: srcCols,
          column: srcCols[0],
          targetTable,
          targetColumns: tgtCols,
          targetColumn: tgtCols[0],
          declaredConstraint: true,
        });
        continue;
      }

      // Table-level UNIQUE
      const uniqMatch = trimmed.match(/^(?:CONSTRAINT\s+[^\s]+\s+)?UNIQUE(?:\s+KEY|\s+INDEX)?(?:\s+[^\s(]+)?\s*\(([^)]+)\)/i);
      if (uniqMatch) {
        const uCols = uniqMatch[1].split(',').map((c) => cleanIdent(c)).filter(Boolean);
        if (uCols.length === 1) uniqueColumns.add(uCols[0].toLowerCase());
        continue;
      }

      // Table-level CHECK (col IN ('a', 'b'))
      const checkMatch = trimmed.match(/^(?:CONSTRAINT\s+[^\s]+\s+)?CHECK\s*\(([\s\S]+)\)$/i);
      if (checkMatch) {
        const inMatch = checkMatch[1].match(/^\s*\(*\s*([^\s(]+)\s+IN\s*\(([^)]+)\)/i);
        if (inMatch) {
          const vals = extractEnumList(inMatch[2]);
          if (vals.length > 0) {
            tableChecks.push({ column: cleanIdent(inMatch[1]).toLowerCase(), values: vals });
          }
        }
        continue;
      }

      if (/^(?:CONSTRAINT|INDEX|KEY|FULLTEXT|SPATIAL|EXCLUDE|LIKE)\b/i.test(trimmed)) {
        continue;
      }

      // Column definition: name + type + rest
      const identMatch = trimmed.match(/^((?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[^\s(]+))\s+([\s\S]+)$/);
      if (!identMatch) continue;

      const colName = cleanIdent(identMatch[1]);
      if (!colName) continue;

      const parsedType = parseColumnType(identMatch[2]);
      if (!parsedType) continue;

      const { dataType, rest, inlineEnum } = parsedType;
      const isPk = /\bPRIMARY\s+KEY\b/i.test(rest);
      const isUnique = /\bUNIQUE\b/i.test(rest) || isPk;
      const nullable = !/\bNOT\s+NULL\b/i.test(rest) && !isPk;

      if (isPk && !primaryKey.includes(colName)) primaryKey.push(colName);
      if (isUnique) uniqueColumns.add(colName.toLowerCase());

      // Check inline enum (PostgreSQL custom type, MySQL ENUM, or inline CHECK (col IN (...)))
      let enumValues = inlineEnum;
      if (!enumValues) {
        const cleanTypeKey = cleanIdent(dataType).toLowerCase();
        if (enums.has(cleanTypeKey)) {
          enumValues = enums.get(cleanTypeKey);
        }
      }
      if (!enumValues) {
        const inlineCheck = rest.match(/\bCHECK\s*\([^)]*\bIN\s*\(([^)]+)\)/i);
        if (inlineCheck) {
          const vals = extractEnumList(inlineCheck[1]);
          if (vals.length > 0) enumValues = vals;
        }
      }

      const inlineComment = rest.match(/\bCOMMENT\s+'((?:''|\\'|[^'])*)'/i);

      columns.push({
        column: colName,
        type: dataType,
        nullable,
        unique: isUnique,
        description: inlineComment ? unescapeSqlString(inlineComment[1]) : null,
        enumValues: enumValues || null,
      });

      // Inline REFERENCES target(col)
      const inlineRef = rest.match(/\bREFERENCES\s+([^\s(]+)\s*\(([^)]+)\)/i);
      if (inlineRef) {
        const { table: targetTable } = extractSchemaAndTable(inlineRef[1]);
        const targetColumn = cleanIdent(inlineRef[2].split(',')[0]);
        foreignKeys.push({
          constraintName: null,
          columns: [colName],
          column: colName,
          targetTable,
          targetColumns: [targetColumn],
          targetColumn,
          declaredConstraint: true,
        });
      }
    }

    // Apply table-level CHECK IN enums and UNIQUE markers
    for (const col of columns) {
      if (uniqueColumns.has(col.column.toLowerCase())) col.unique = true;
      if (!col.enumValues) {
        const foundCheck = tableChecks.find((c) => c.column === col.column.toLowerCase());
        if (foundCheck) col.enumValues = foundCheck.values;
      }
    }

    const tableRecord = {
      name: tableName,
      schema,
      description: tableCommentMatch ? unescapeSqlString(tableCommentMatch[1]) : null,
      primaryKey,
      columns,
      foreignKeys,
    };

    tablesMap.set(key, tableRecord);
    tableOrder.push(key);
  }

  // 3. Parse ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY / PRIMARY KEY
  const alterFkRegex =
    /ALTER\s+TABLE\s+(?:ONLY\s+)?([^\s;]+)\s+ADD\s+(?:CONSTRAINT\s+([^\s]+)\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s+REFERENCES\s+([^\s(]+)\s*\(([^)]+)\)/gi;
  let alterFk;
  while ((alterFk = alterFkRegex.exec(cleaned)) !== null) {
    const { table: srcTable } = extractSchemaAndTable(alterFk[1]);
    const rec = tablesMap.get(srcTable.toLowerCase());
    if (!rec) continue;

    const srcCols = alterFk[3].split(',').map((c) => cleanIdent(c)).filter(Boolean);
    const { table: targetTable } = extractSchemaAndTable(alterFk[4]);
    const tgtCols = alterFk[5].split(',').map((c) => cleanIdent(c)).filter(Boolean);

    const exists = rec.foreignKeys.some(
      (fk) =>
        fk.column.toLowerCase() === srcCols[0]?.toLowerCase() &&
        fk.targetTable.toLowerCase() === targetTable.toLowerCase(),
    );
    if (!exists && srcCols.length > 0) {
      rec.foreignKeys.push({
        constraintName: alterFk[2] ? cleanIdent(alterFk[2]) : null,
        columns: srcCols,
        column: srcCols[0],
        targetTable,
        targetColumns: tgtCols,
        targetColumn: tgtCols[0],
        declaredConstraint: true,
      });
    }
  }

  const alterPkRegex =
    /ALTER\s+TABLE\s+(?:ONLY\s+)?([^\s;]+)\s+ADD\s+(?:CONSTRAINT\s+[^\s]+\s+)?PRIMARY\s+KEY\s*(?:CLUSTERED|NONCLUSTERED)?\s*\(([^)]+)\)/gi;
  let alterPk;
  while ((alterPk = alterPkRegex.exec(cleaned)) !== null) {
    const { table: srcTable } = extractSchemaAndTable(alterPk[1]);
    const rec = tablesMap.get(srcTable.toLowerCase());
    if (!rec) continue;

    for (const rawCol of alterPk[2].split(',')) {
      const c = cleanIdent(rawCol);
      if (c && !rec.primaryKey.includes(c)) {
        rec.primaryKey.push(c);
        const colObj = rec.columns.find((x) => x.column.toLowerCase() === c.toLowerCase());
        if (colObj) {
          colObj.nullable = false;
          colObj.unique = true;
        }
      }
    }
  }

  // 4. Parse PostgreSQL COMMENT ON TABLE / COMMENT ON COLUMN
  const tableCommentRegex = /COMMENT\s+ON\s+TABLE\s+([^\s;]+)\s+IS\s+'((?:''|\\'|[^'])*)'\s*;/gi;
  let tc;
  while ((tc = tableCommentRegex.exec(cleaned)) !== null) {
    const { table } = extractSchemaAndTable(tc[1]);
    const rec = tablesMap.get(table.toLowerCase());
    if (rec && !rec.description) rec.description = unescapeSqlString(tc[2]);
  }

  const colCommentRegex = /COMMENT\s+ON\s+COLUMN\s+([^\s;]+)\s+IS\s+'((?:''|\\'|[^'])*)'\s*;/gi;
  let cc;
  while ((cc = colCommentRegex.exec(cleaned)) !== null) {
    const segs = cc[1].split('.').map((s) => cleanIdent(s)).filter(Boolean);
    if (segs.length < 2) continue;
    const colName = segs[segs.length - 1];
    const tableName = segs[segs.length - 2];
    const rec = tablesMap.get(tableName.toLowerCase());
    if (!rec) continue;
    const colObj = rec.columns.find((x) => x.column.toLowerCase() === colName.toLowerCase());
    if (colObj && !colObj.description) colObj.description = unescapeSqlString(cc[2]);
  }

  return {
    dialect,
    tables: tableOrder.map((k) => tablesMap.get(k)),
  };
}
