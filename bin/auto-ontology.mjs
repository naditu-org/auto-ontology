#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  PACKAGE_VERSION,
  SAMPLE_ERP_SQL,
  diffOntologies,
  emitMarkdown,
  emitMcpTools,
  emitMermaid,
  emitTypeScript,
  inferOntology,
  inferOntologyFromSql,
  lintOntology,
} from '../src/index.mjs';

const args = process.argv.slice(2);

function printHelp() {
  console.log(`auto-ontology v${PACKAGE_VERSION}
Zero-dependency Operational Ontology CLI for SQL DDL, Prisma, and OpenAPI schemas.

Commands:
  auto-ontology inspect <path|dir|-> [options]   Infer ObjectTypes, multi-role LinkTypes & ActionTypes
  auto-ontology mcp <path|dir|-> [--out file]    Generate Model Context Protocol (MCP) tool definitions
  auto-ontology lint <path|dir|-> [options]      Score & audit schema for AI agent readiness (CI-friendly)
  auto-ontology diff <before> <after> [options]  Detect breaking ontology drift & newly exposed PII
  auto-ontology demo [--format <fmt>]            Run instantly on a bundled enterprise ERP schema

Options:
  --format <json|mcp|mermaid|markdown|ts>        Output format for inspect / demo (default: json)
  --out <file>                                   Write output to file instead of stdout
  --no-implicit-links                            Only emit declared FOREIGN KEY LinkTypes
  --fail-on <error|warn>                         Exit code 1 on lint errors (or warnings)
  --fail-on-breaking                             Exit code 1 when diff finds breaking changes
  --json                                         Machine-readable JSON output for lint / diff
  --quiet                                        Suppress human summary hints
  -v, --version                                  Print version
  -h, --help                                     Show this help message

Examples:
  npx auto-ontology demo
  npx auto-ontology inspect ./schema.sql --out ./ontology.json
  npx auto-ontology inspect ./migrations/ --format mermaid --out ./ontology.mmd
  npx auto-ontology mcp ./prisma/schema.prisma --out ./mcp-tools.json
  pg_dump --schema-only mydb | npx auto-ontology lint - --fail-on error

Production ERP Runtime (SAP, Logo Tiger, Netsis, Nebim V3, Odoo, Oracle):
  Operational Ontology Platform: https://naditu.com/ontology
  ERP Connectors & Security:     https://naditu.com/connectors | https://naditu.com/security
  Open Ontology Reference:       https://ontoloji.org`);
}

function getFlagValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx === -1) return null;
  const val = argv[idx + 1];
  if (!val || val.startsWith('-')) return null;
  return val;
}

function hasFlag(argv, ...flags) {
  return flags.some((f) => argv.includes(f));
}

function getPositionals(argv) {
  const flagsWithValue = new Set(['--format', '--out', '--fail-on']);
  const pos = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (flagsWithValue.has(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith('-') && token !== '-') continue;
    pos.push(token);
  }
  return pos;
}

function readStdin() {
  return fs.readFileSync(0, 'utf8');
}

function loadSpecFromInput(inputArg, options = {}) {
  if (inputArg === '-') {
    const content = readStdin();
    return inferOntology(content, options);
  }

  const resolved = path.resolve(process.cwd(), inputArg);
  if (!fs.existsSync(resolved)) {
    console.error(`Error: Path not found: ${resolved}`);
    process.exit(1);
  }

  const stat = fs.statSync(resolved);
  if (stat.isDirectory()) {
    const files = fs
      .readdirSync(resolved)
      .filter((f) => /\.(sql|ddl)$/i.test(f))
      .sort();
    if (files.length === 0) {
      console.error(`Error: No .sql or .ddl files found in directory: ${resolved}`);
      process.exit(1);
    }
    const combined = files
      .map((f) => `-- Source: ${f}\n${fs.readFileSync(path.join(resolved, f), 'utf8')}`)
      .join('\n\n');
    return inferOntologyFromSql(combined, options);
  }

  const content = fs.readFileSync(resolved, 'utf8');
  // If diff receives an already-generated auto-ontology JSON spec, return it directly
  if (resolved.toLowerCase().endsWith('.json')) {
    try {
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed?.objectTypes) && Array.isArray(parsed?.linkTypes)) {
        return parsed;
      }
    } catch {
      // fall through to parser for helpful error
    }
  }

  return inferOntology(content, { ...options, filename: resolved });
}

function formatSpec(spec, fmt) {
  switch (fmt) {
    case 'json':
      return JSON.stringify(spec, null, 2) + '\n';
    case 'mcp':
      return JSON.stringify(emitMcpTools(spec), null, 2) + '\n';
    case 'mermaid':
      return emitMermaid(spec);
    case 'markdown':
    case 'md':
      return emitMarkdown(spec);
    case 'ts':
    case 'typescript':
      return emitTypeScript(spec);
    default:
      console.error(`Unknown format "${fmt}". Expected one of: json, mcp, mermaid, markdown, ts.`);
      process.exit(1);
  }
}

function writeOrPrint(content, outFile, summaryLine, quiet) {
  if (outFile) {
    const resolvedOut = path.resolve(process.cwd(), outFile);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    fs.writeFileSync(resolvedOut, content, 'utf8');
    if (!quiet) {
      console.log(`${summaryLine} -> ${resolvedOut}`);
    }
  } else {
    process.stdout.write(content);
  }
}

function printLintReport(spec, report, quiet) {
  const s = spec.summary;
  console.log(`auto-ontology lint (v${PACKAGE_VERSION}) | dialect: ${spec.sourceDialect}`);
  console.log(
    `Agent-Readiness Score: ${report.agentReadinessScore}/100 | ` +
      `${s.objectTypes} ObjectTypes, ${s.linkTypes} LinkTypes (${s.multiRolePairs} multi-role pairs), ` +
      `${s.actionTypes} ActionTypes, ${s.sensitiveColumns} sensitive cols`,
  );
  console.log(
    `Diagnostics: ${report.counts.errors} error(s), ${report.counts.warnings} warning(s), ${report.counts.info} info\n`,
  );

  for (const d of report.diagnostics) {
    const tag = d.severity.toUpperCase().padEnd(5);
    const loc = [d.objectType, d.property].filter(Boolean).join('.');
    console.log(`  [${tag}] ${d.code}${loc ? ` (${loc})` : ''}`);
    console.log(`          ${d.message}`);
    console.log(`          Fix: ${d.remediation}`);
  }

  if (!quiet) {
    const hasGovernanceFindings =
      s.sensitiveColumns > 0 || report.counts.errors > 0 || report.counts.warnings > 0;
    console.log('');
    if (hasGovernanceFindings) {
      console.log(
        'Next step: Enforce deterministic PII masking, row-level RBAC, and DRAFT -> APPROVAL -> COMMIT gates in production -> https://naditu.com/security',
      );
    } else {
      console.log(
        'Next step: Run this ontology live over ERP/SQL data with governed MCP tools -> https://naditu.com/ontology',
      );
    }
  }
}

function main() {
  if (args.length === 0 || hasFlag(args, '--help', '-h')) {
    printHelp();
    process.exit(0);
  }

  if (hasFlag(args, '--version', '-v')) {
    console.log(PACKAGE_VERSION);
    process.exit(0);
  }

  const positionals = getPositionals(args);
  const cmd = positionals[0];
  const quiet = hasFlag(args, '--quiet');
  const inferImplicitLinks = !hasFlag(args, '--no-implicit-links');

  if (cmd === 'inspect' || cmd === 'mcp') {
    const inputArg = positionals[1];
    if (!inputArg) {
      console.error(`Missing input path. Usage: auto-ontology ${cmd} <path|dir|-> [--out file]`);
      process.exit(1);
    }
    const format = cmd === 'mcp' ? 'mcp' : (getFlagValue(args, '--format') || 'json').toLowerCase();
    const outFile = getFlagValue(args, '--out');
    const spec = loadSpecFromInput(inputArg, { inferImplicitLinks });
    const output = formatSpec(spec, format);
    const s = spec.summary;
    const summaryLine =
      format === 'mcp'
        ? `[auto-ontology] Generated MCP tools for ${s.objectTypes} ObjectTypes & ${s.linkTypes} LinkTypes`
        : `[auto-ontology] Wrote ${s.objectTypes} ObjectTypes, ${s.linkTypes} LinkTypes, ${s.actionTypes} ActionTypes (score ${s.agentReadinessScore}/100)`;
    writeOrPrint(output, outFile, summaryLine, quiet);
    if (outFile && !quiet) {
      console.log('Need live ERP execution with RBAC & human approval gates? https://naditu.com/ontology');
    }
    process.exit(0);
  }

  if (cmd === 'lint') {
    const inputArg = positionals[1];
    if (!inputArg) {
      console.error('Missing input path. Usage: auto-ontology lint <path|dir|-> [--fail-on error|warn] [--json]');
      process.exit(1);
    }
    const spec = loadSpecFromInput(inputArg, { inferImplicitLinks });
    const report = lintOntology(spec);
    const asJson = hasFlag(args, '--json');
    const failOn = (getFlagValue(args, '--fail-on') || '').toLowerCase();

    if (asJson) {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    } else {
      printLintReport(spec, report, quiet);
    }

    if (failOn === 'error' && report.counts.errors > 0) process.exit(1);
    if (failOn === 'warn' && (report.counts.errors > 0 || report.counts.warnings > 0)) process.exit(1);
    process.exit(0);
  }

  if (cmd === 'diff') {
    const beforeArg = positionals[1];
    const afterArg = positionals[2];
    if (!beforeArg || !afterArg) {
      console.error('Usage: auto-ontology diff <before> <after> [--json] [--fail-on-breaking]');
      process.exit(1);
    }
    const beforeSpec = loadSpecFromInput(beforeArg, { inferImplicitLinks });
    const afterSpec = loadSpecFromInput(afterArg, { inferImplicitLinks });
    const diff = diffOntologies(beforeSpec, afterSpec);
    const asJson = hasFlag(args, '--json');

    if (asJson) {
      process.stdout.write(JSON.stringify(diff, null, 2) + '\n');
    } else {
      console.log(`auto-ontology diff (v${PACKAGE_VERSION})`);
      console.log(
        `Changes: ${diff.hasChanges ? 'YES' : 'NONE'} | Breaking changes: ${diff.breakingChanges} | Newly exposed sensitive cols: ${diff.newlyExposedSensitive.length}`,
      );
      if (diff.addedObjectTypes.length) console.log(`  + ObjectTypes: ${diff.addedObjectTypes.join(', ')}`);
      if (diff.removedObjectTypes.length) console.log(`  - ObjectTypes (BREAKING): ${diff.removedObjectTypes.join(', ')}`);
      if (diff.addedLinkTypes.length) console.log(`  + LinkTypes: ${diff.addedLinkTypes.join(', ')}`);
      if (diff.removedLinkTypes.length) console.log(`  - LinkTypes (BREAKING): ${diff.removedLinkTypes.join(', ')}`);
      for (const ch of diff.propertyChanges) {
        const br = ch.breaking ? ' [BREAKING]' : '';
        console.log(`  ~ ${ch.objectType}.${ch.property}: ${ch.change}${br}`);
      }
      for (const s of diff.newlyExposedSensitive) {
        console.log(`  ! Sensitive column added: ${s.objectType}.${s.property} (${s.sensitivity})`);
      }
      if (!quiet && diff.newlyExposedSensitive.length > 0) {
        console.log('\nMask sensitive fields in deterministic middleware before exposing to agents: https://naditu.com/security');
      }
    }

    if (hasFlag(args, '--fail-on-breaking') && diff.breakingChanges > 0) process.exit(1);
    process.exit(0);
  }

  if (cmd === 'demo') {
    const fmt = (getFlagValue(args, '--format') || 'summary').toLowerCase();
    const outFile = getFlagValue(args, '--out');
    const spec = inferOntologyFromSql(SAMPLE_ERP_SQL, { inferImplicitLinks });

    if (fmt === 'summary') {
      const report = lintOntology(spec);
      const mcp = emitMcpTools(spec);
      console.log(`auto-ontology demo (v${PACKAGE_VERSION}) | Enterprise Mini-ERP Schema\n`);
      console.log(`Parsed ${spec.summary.objectTypes} ObjectTypes: ${spec.objectTypes.map((o) => o.name).join(', ')}`);
      console.log(`Preserved ${spec.summary.linkTypes} bidirectional LinkTypes (${spec.summary.multiRolePairs} multi-role pair):`);
      for (const l of spec.linkTypes) {
        const tag = l.declaredConstraint ? 'declared FK' : 'inferred from naming';
        console.log(`  - ${l.sourceObject}.${l.forwardApiName} -> ${l.targetObject} (${l.join}) [${tag}]`);
      }
      console.log(`\nGenerated ${mcp.summary.totalTools} MCP tool definitions (${mcp.summary.readTools} read/traverse + ${mcp.summary.stagedWriteTools} staged draft-write).`);
      console.log('');
      printLintReport(spec, report, true);
      if (!quiet) {
        console.log('\nTry other views on this demo schema:');
        console.log('  npx auto-ontology demo --format mcp       # Ready-to-use MCP tool manifest');
        console.log('  npx auto-ontology demo --format mermaid   # Multi-role ER graph');
        console.log('  npx auto-ontology demo --format ts        # Strict TypeScript interfaces');
        console.log('  npx auto-ontology demo --format markdown  # Shareable architecture audit');
        console.log('\nRun on your own schema:');
        console.log('  npx auto-ontology inspect ./schema.sql --out ./ontology.json');
        console.log('\nReady to execute governed ontologies live against SAP, Logo Tiger, Netsis, Odoo & SQL ERPs?');
        console.log('  https://naditu.com/ontology  |  https://naditu.com/connectors');
      }
      process.exit(0);
    }

    const output = formatSpec(spec, fmt);
    writeOrPrint(output, outFile, `[auto-ontology] Wrote demo (${fmt})`, quiet);
    process.exit(0);
  }

  console.error(`Unknown command: "${cmd}"\nRun "auto-ontology --help" for usage.`);
  process.exit(1);
}

main();
