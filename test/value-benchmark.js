import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { scenarios } from './benchmark-cases.js';

const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const label = repeat => (repeat ? 'repeat' : 'progress');

function baselines(first, second) {
  const normalize = text => text.toLowerCase().match(/[a-z0-9]+/g);
  const [a, b] = [normalize(first), normalize(second)];
  const left = new Set(a);
  const right = new Set(b);
  const common = [...left].filter(word => right.has(word)).length;
  return {
    exact: label(a.join(' ') === b.join(' ')),
    jaccard: label(common / new Set([...a, ...b]).size >= 0.5),
  };
}

async function review(first, second) {
  const client = new Client({ name: 'value-benchmark', version: '1' });
  const home = await mkdtemp(join(tmpdir(), 'mtd-benchmark-'));
  try {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [entry],
      cwd: home,
      env: { HOME: home, USERPROFILE: home },
      stderr: 'ignore',
    });
    await client.connect(transport);
    let session;
    let bytes = 0;
    const start = performance.now();
    for (const [index, thought] of [first, second].entries()) {
      const result = await client.callTool({
        name: 'map-think-do',
        arguments: {
          thought,
          thought_number: index + 1,
          total_thoughts: 4,
          next_thought_needed: true,
        },
      });
      assert.equal(result.isError, false);
      const text = result.content[0].text;
      bytes += Buffer.byteLength(text);
      const step = JSON.parse(text);
      assert.equal(step.status, 'processed');
      assert.equal(step.thought_history_length, index + 1);
      assert.equal(step.thought_number, index + 1);
      assert.ok(step.session_id);
      if (index === 0) {
        session = step.session_id;
        continue;
      }
      assert.ok(session === step.session_id, 'Session changed between calls');
      assert.ok(Array.isArray(step.ai_recommendations) && step.ai_recommendations.length);
      const advice = step.ai_recommendations;
      return {
        ms: Number((performance.now() - start).toFixed(2)),
        bytes,
        warning: label(advice.some(line => line.includes('highly similar to a recent step'))),
        advice: advice.join('\n'),
      };
    }
  } finally {
    try {
      await client.close();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }
}

function lms(args) {
  return execFileSync('lms', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60000,
    maxBuffer: 65536,
    killSignal: 'SIGKILL',
  });
}

const system = [
  'Review two debugging steps. Reply with only REPEAT or PROGRESS.',
  'REPEAT means the second step proposes the same work again.',
  'PROGRESS means it adds a result, changes the conditions, or tests a different idea.',
].join(' ');

function classify(model, prompt) {
  const stdout = lms([
    'chat',
    model,
    '--dont-fetch-catalog',
    '--reasoning',
    'off',
    '-s',
    system,
    '-p',
    prompt,
  ]);
  const answer = stripVTControlCharacters(stdout).trim().toLowerCase();
  return ['repeat', 'progress'].includes(answer) ? answer : 'invalid';
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return (sorted[mid] + sorted[sorted.length - 1 - mid]) / 2;
}

function summarize(rows, methods) {
  const count = test => rows.filter(test).length;
  const scores = {};
  for (const method of methods) {
    scores[method] = {
      caught: count(r => r.expected === 'repeat' && r[method] === 'repeat'),
      falseAlarms: count(r => r.expected === 'progress' && r[method] === 'repeat'),
      invalid: count(r => r[method] === 'invalid'),
      correct: count(r => r[method] === r.expected),
    };
  }
  const summary = {
    cases: rows.length,
    repeats: count(r => r.expected === 'repeat'),
    scores,
    medianMs: Number(median(rows.map(r => r.ms)).toFixed(2)),
    medianBytes: median(rows.map(r => r.bytes)),
  };
  if (methods.includes('assisted')) {
    summary.wins = count(r => r.assisted === r.expected && r.plain !== r.expected);
    summary.losses = count(r => r.plain === r.expected && r.assisted !== r.expected);
    summary.ties = rows.length - summary.wins - summary.losses;
  }
  return summary;
}

class UsageError extends Error {}

async function main(args) {
  const methods = ['exact', 'jaccard', 'warning'];
  const model = args[1];
  if (args.length) {
    if (
      args.length !== 2 ||
      args[0] !== '--model' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/.test(model)
    ) {
      throw new UsageError('Usage: node test/value-benchmark.js [--model loaded-identifier]');
    }
    const stdout = lms(['ps', '--json']);
    const loaded = JSON.parse(stdout).some(m => m.type === 'llm' && m.identifier === model);
    if (!loaded) throw new UsageError('Load the requested model in LM Studio first');
    methods.push('plain', 'assisted');
  }
  const rows = [];
  for (const [index, scenario] of scenarios.entries()) {
    for (const expected of ['repeat', 'progress']) {
      const { id, first } = scenario;
      const second = scenario[expected];
      const { advice, ...result } = await review(first, second);
      const row = { id, expected, ...baselines(first, second), ...result };
      if (model) {
        const steps = 'Step 1: ' + first + '\nStep 2: ' + second;
        const prompts = { plain: steps, assisted: steps + '\nAdvisory notes:\n' + advice };
        const order = index % 2 === 0 ? ['plain', 'assisted'] : ['assisted', 'plain'];
        for (const arm of order) row[arm] = classify(model, prompts[arm]);
      }
      rows.push(row);
    }
  }
  console.log(JSON.stringify({ summary: summarize(rows, methods), rows }, null, 2));
}

main(process.argv.slice(2)).catch(error => {
  // Child process errors may contain complete command lines and model prompts.
  const reason = error instanceof UsageError ? error.message : error.code;
  console.error('Benchmark failed:', reason ?? 'Check the build and local model configuration');
  process.exitCode = 1;
});
