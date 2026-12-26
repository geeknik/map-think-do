#!/usr/bin/env node

import { parseArgs } from 'node:util';

const comparing = process.argv[2] === 'compare';
async function main() {
  // Local comparisons must not initialize the MCP server, plugins or storage.
  if (comparing) {
    const { compareCli } = await import('./src/compare-cli.js');
    process.exitCode = compareCli(process.argv.slice(3));
    return;
  }

  const { values } = parseArgs({
    options: {
      debug: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    console.info(`map-think-do

Usage:
  map-think-do [--debug] [--help]
  map-think-do compare [--json] BASE HEAD

Options:
  --debug    Enable verbose logging while keeping request-content redaction enabled
  --help     Show this help text

Run map-think-do compare --help for report formats and exit codes.
`);
    return;
  }

  const { runServer } = await import('./src/server.js');
  if (values.debug) {
    console.error('Starting server in debug mode');
  }

  await runServer(values.debug);
}

main().catch(() => {
  console.error(comparing ? 'Comparison failed.' : 'Failed to start the map-think-do server.');
  process.exit(comparing ? 2 : 1);
});
