#!/usr/bin/env node

/**
 * Integrated Test Runner for Map. Think. Do.
 *
 * A streamlined testing solution that manages server and client processes
 * while ensuring proper JSON-RPC protocol implementation. Key features:
 *
 * 1. Properly handles JSON-RPC notifications (no waiting for responses)
 * 2. Captures all communication in dedicated log files
 * 3. Provides clear test result summaries
 * 4. Works reliably without requiring separate terminals
 *
 * This approach solves the test visibility issues caused by StdioClientTransport
 * capturing stdout for JSON-RPC communication.
 */

// Basic Thought interface
interface Thought {
  thought: string;
  thought_number: number;
  total_thoughts: number;
  next_thought_needed: boolean;
  branch_from_thought?: number;
  branch_id?: string;
  is_revision?: boolean;
  revises_thought?: number;
}

// Test scenario definition
interface TestScenario {
  name: string;
  description: string;
  thoughts: (Thought | { invalid: Record<string, unknown>; expectedError: string })[];
}

// Types for JSON-RPC params
interface InitializeParams {
  protocolVersion: string;
  capabilities: Record<string, unknown>;
  clientInfo: {
    name: string;
    version: string;
  };
}

interface ToolsListParams {
  // Empty object for tools/list
}

interface ToolsCallParams {
  name: string;
  arguments: Record<string, unknown>;
}

type JsonRpcParams = InitializeParams | ToolsListParams | ToolsCallParams | Record<string, unknown>;

// JSON-RPC related interfaces
interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params: JsonRpcParams;
}

interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: JsonRpcParams;
}

interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number;
  result?: Record<string, unknown>;
  error?: JsonRpcError;
}

// Test result structures
interface ThoughtResult {
  thought: Thought | Record<string, unknown>;
  response?: JsonRpcResponse;
  success: boolean;
  error?: string;
}

interface TestResult {
  name: string;
  description: string;
  thoughts: ThoughtResult[];
  successful: boolean;
  totalThoughts: number;
  successfulThoughts: number;
}

interface CombinedResults {
  timestamp: string;
  scenarios: TestResult[];
  totalScenarios: number;
  totalThoughts: number;
  totalSuccessfulThoughts: number;
  overallSuccess: boolean;
}

// Options interface
interface TestOptions {
  scenario: string;
  verbose: boolean;
}

import { ReadBuffer } from '@modelcontextprotocol/sdk/shared/stdio.js';
import { CallToolResultSchema, ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { ChildProcess, spawn } from 'child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';

// Find project root by looking for package.json
function findProjectRoot(startDir: string): string {
  let currentDir = startDir;

  // Walk up the directory tree until we find package.json
  while (currentDir !== path.parse(currentDir).root) {
    if (fs.existsSync(path.join(currentDir, 'package.json'))) {
      return currentDir;
    }
    currentDir = path.dirname(currentDir);
  }

  // If we reach the filesystem root without finding package.json,
  // fall back to the original calculation
  return path.join(startDir, '..');
}

// Get current file directory and find project root
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = findProjectRoot(__dirname);

// Log the detected project root for debugging
console.error(`Detected project root: ${projectRoot}`);

// Create log directories
const logsDir = path.join(projectRoot, 'logs');
const testResultsDir = path.join(projectRoot, 'test-results');

// Ensure directories exist
for (const dir of [logsDir, testResultsDir]) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

// Generate timestamp
const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

// Create log files
const logFile = path.join(logsDir, `custom-test-${timestamp}.log`);
const resultFile = path.join(testResultsDir, `custom-result-${timestamp}.json`);

// Create writable stream
const logStream = fs.createWriteStream(logFile, { flags: 'a' });

// Logger function with stream writable check
function log(message: string): void {
  const timestamp = new Date().toISOString();
  const logMessage = `${timestamp} ${message}\n`;
  // Only write to logStream if it is still writable
  if (logStream.writable) {
    logStream.write(logMessage);
  }
  console.error(message);
}

// Parse command line arguments
const args = process.argv.slice(2);
const options: TestOptions = {
  scenario: args.find((arg: string) => !arg.startsWith('-')) || 'basic',
  verbose: args.includes('--verbose') || args.includes('-v'),
};

// Log startup information
log(`Map. Think. Do. E2E Test Runner starting`);
log(`Log file: ${logFile}`);
log(`Result file: ${resultFile}`);
log(`Running scenario: ${options.scenario}`);
log(`Verbose mode: ${options.verbose}`);

// Define the test scenarios
const testScenarios: Record<string, TestScenario> = {
  basic: {
    name: 'Basic thought flow',
    description: 'Tests a linear sequence of thoughts without branches or revisions',
    thoughts: [
      {
        thought: "First step: Define the problem we're trying to solve.",
        thought_number: 1,
        total_thoughts: 4,
        next_thought_needed: true,
      },
      {
        thought: 'Second step: Break down the problem into smaller parts.',
        thought_number: 2,
        total_thoughts: 4,
        next_thought_needed: true,
      },
      {
        thought: 'Third step: Analyze each part and identify solutions.',
        thought_number: 3,
        total_thoughts: 4,
        next_thought_needed: true,
      },
      {
        thought: 'Fourth step: Combine the solutions into a comprehensive approach.',
        thought_number: 4,
        total_thoughts: 4,
        next_thought_needed: false,
      },
    ],
  },

  branch: {
    name: 'Thought flow with branching',
    description: 'Tests the ability to branch into alternative thought paths',
    thoughts: [
      {
        thought: 'Main approach: Define the problem scope.',
        thought_number: 1,
        total_thoughts: 5,
        next_thought_needed: true,
      },
      {
        thought: 'Identify potential solution methodologies.',
        thought_number: 2,
        total_thoughts: 5,
        next_thought_needed: true,
      },
      {
        thought: 'Alternative approach: Consider the problem from first principles.',
        thought_number: 3,
        total_thoughts: 5,
        branch_from_thought: 1,
        branch_id: 'B1',
        next_thought_needed: true,
      },
      {
        thought: 'Continue main approach: Evaluate methodologies against requirements.',
        thought_number: 3,
        total_thoughts: 5,
        next_thought_needed: true,
      },
      {
        thought: 'B1: Break down the problem to its fundamental components.',
        thought_number: 4,
        total_thoughts: 5,
        branch_from_thought: 3,
        branch_id: 'B1',
        next_thought_needed: true,
      },
      {
        thought: 'Final main approach: Select the most appropriate methodology.',
        thought_number: 4,
        total_thoughts: 5,
        next_thought_needed: false,
      },
      {
        thought: 'B1: Construct solution directly from fundamental components.',
        thought_number: 5,
        total_thoughts: 5,
        branch_from_thought: 4,
        branch_id: 'B1',
        next_thought_needed: false,
      },
    ],
  },

  revision: {
    name: 'Thought flow with revision',
    description: 'Tests the ability to revise previous thoughts',
    thoughts: [
      {
        thought: 'Initial analysis of the problem domain.',
        thought_number: 1,
        total_thoughts: 4,
        next_thought_needed: true,
      },
      {
        thought: 'Proposed solution based on initial understanding.',
        thought_number: 2,
        total_thoughts: 4,
        next_thought_needed: true,
      },
      {
        thought:
          'Wait, I made an error in my initial analysis. The problem actually involves asynchronous operations.',
        thought_number: 3,
        total_thoughts: 5,
        is_revision: true,
        revises_thought: 1,
        next_thought_needed: true,
      },
      {
        thought: 'Given the asynchronous nature, we need to revise our solution approach.',
        thought_number: 4,
        total_thoughts: 5,
        is_revision: true,
        revises_thought: 2,
        next_thought_needed: true,
      },
      {
        thought: 'Final solution incorporating asynchronous handling and error management.',
        thought_number: 5,
        total_thoughts: 5,
        next_thought_needed: false,
      },
    ],
  },

  error: {
    name: 'Error handling tests',
    description: 'Tests various error conditions and edge cases',
    thoughts: [
      {
        expectedError: 'thought:',
        invalid: {
          thought_number: 1,
          total_thoughts: 3,
          next_thought_needed: true,
        },
      },
      {
        expectedError: 'next_thought_needed:',
        invalid: {
          thought: 'This is missing next_thought_needed field',
          thought_number: 1,
          total_thoughts: 3,
        },
      },
      {
        expectedError: 'thought_number:',
        invalid: {
          thought: 'Invalid thought_number type',
          thought_number: '1',
          total_thoughts: 3,
          next_thought_needed: true,
        },
      },
      {
        expectedError: 'Thought limit reached',
        invalid: {
          thought: 'This exceeds the maximum thought number',
          thought_number: 21,
          total_thoughts: 25,
          next_thought_needed: true,
        },
      },
      {
        expectedError: 'Invalid branch reference',
        invalid: {
          thought: 'This references a non-existent branch point',
          thought_number: 1,
          total_thoughts: 3,
          branch_from_thought: 100,
          branch_id: 'INVALID',
          next_thought_needed: true,
        },
      },
      {
        expectedError: 'Remove unknown fields',
        invalid: {
          thought: 'Unexpected argument',
          thought_number: 1,
          total_thoughts: 1,
          next_thought_needed: false,
          unexpected: true,
        },
      },

      // Valid thought (to ensure the server is still functional)
      {
        thought: 'This is a valid thought after error tests',
        thought_number: 1,
        total_thoughts: 1,
        next_thought_needed: false,
      },
    ],
  },

  perf: {
    name: 'Performance testing',
    description: 'Tests performance with a long sequence of thoughts',
    thoughts: Array.from({ length: 20 }, (_, i) => ({
      thought: `Performance test thought ${i + 1}. This is a longer thought to simulate more realistic content that the server would process in a real-world scenario. Including more text increases the processing load slightly to better measure performance characteristics.`,
      thought_number: i + 1,
      total_thoughts: 20,
      next_thought_needed: i < 19, // Only the last one has next_thought_needed: false
    })),
  },
};

async function startServer(home: string): Promise<ChildProcess> {
  return new Promise<ChildProcess>((resolve, reject) => {
    // Start the server
    log('Starting server process...');

    // Check if the index.js file exists
    const indexJsPath = path.join(projectRoot, 'dist/index.js');
    if (!fs.existsSync(indexJsPath)) {
      throw new Error(`Server entry point not found at ${indexJsPath}`);
    }

    log(`Using server entry point: ${indexJsPath}`);
    const serverProcess = spawn(process.execPath, [indexJsPath, '--debug'], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stdio: 'pipe',
      shell: false,
    });

    // Handle server stderr for logging
    serverProcess.stderr.on('data', (data: Buffer) => {
      const message = data.toString();
      log(`[SERVER] ${message.trim()}`);
    });

    // The initialize request doubles as the readiness check.
    serverProcess.once('error', reject);
    serverProcess.once('spawn', () => resolve(serverProcess));
  });
}

// Run a test scenario
async function runTestScenario(
  serverProcess: ChildProcess,
  scenario: TestScenario
): Promise<TestResult> {
  log(`Running test scenario: ${scenario.name}`);
  log(scenario.description);

  // Results container
  const results: TestResult = {
    name: scenario.name,
    description: scenario.description,
    thoughts: [],
    successful: true,
    totalThoughts: scenario.thoughts.length,
    successfulThoughts: 0,
  };

  // Initialize server with JSON-RPC
  log('Sending initialize request...');
  const initResponse = await sendJsonRpcMessage(serverProcess, {
    jsonrpc: '2.0',
    id: 0,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: {
        name: 'custom-test-client',
        version: '1.0.0',
      },
    },
  });

  if (initResponse.error || typeof initResponse.result?.protocolVersion !== 'string') {
    throw new Error('Invalid initialize response');
  }

  // Send initialize notification - notifications don't need a response
  log('Sending initialized notification...');
  await sendJsonRpcNotification(serverProcess, {
    jsonrpc: '2.0',
    method: 'notifications/initialized',
  });

  // Request tools list
  log('Requesting tools list...');
  const toolsResponse = await sendJsonRpcMessage(serverProcess, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/list',
    params: {},
  });

  const list = ListToolsResultSchema.safeParse(toolsResponse.result);
  const tool = list.data?.tools.find(item => item.name === 'map-think-do');
  const feedback = list.data?.tools.find(item => item.name === 'map-think-do-feedback');
  if (
    !tool?.inputSchema.properties?.thought ||
    tool.inputSchema.additionalProperties !== false ||
    !feedback?.inputSchema.properties?.session_id
  ) {
    log('Error: missing or invalid map-think-do tool schema');
    results.successful = false;
    return results;
  }

  log('Found map-think-do tool, running thoughts...');

  // Run each thought
  for (let index = 0; index < scenario.thoughts.length; index++) {
    const testCase = scenario.thoughts[index];
    const thought = 'invalid' in testCase ? testCase.invalid : testCase;
    const expectedError = 'invalid' in testCase ? testCase.expectedError : undefined;
    log(`Sending thought #${index + 1}/${scenario.thoughts.length}`);

    try {
      const response = await sendJsonRpcMessage(serverProcess, {
        jsonrpc: '2.0',
        id: index + 2, // Start from id 2 (after initialize and tools/list)
        method: 'tools/call',
        params: {
          name: 'map-think-do',
          arguments: thought,
        },
      });

      const result = CallToolResultSchema.safeParse(response.result).data;
      const block = result?.content[0];
      const text = block?.type === 'text' ? block.text : '';
      const payload = result?.isError === false ? JSON.parse(text) : undefined;
      const success =
        !response.error &&
        payload?.status === 'processed' &&
        payload.thought_number === thought.thought_number &&
        payload.thought_history_length === results.successfulThoughts + 1;
      const expectedFailure =
        !response.error &&
        result?.isError === true &&
        expectedError !== undefined &&
        text.includes(expectedError);

      if (success) results.successfulThoughts++;
      if (expectedError === undefined ? success : expectedFailure) {
        log(`✓ Thought #${index + 1} ${success ? 'succeeded' : 'returned the expected error'}`);
      } else {
        log(`✗ Thought #${index + 1} expected ${expectedError ?? 'a successful result'}`);
        results.successful = false;
      }

      // Store the result
      results.thoughts.push({
        thought,
        response,
        success,
      });

      if (options.verbose) {
        log(`Response: ${JSON.stringify(response)}`);
      }
    } catch (error) {
      log(
        `Error sending thought #${index + 1}: ${error instanceof Error ? error.message : String(error)}`
      );
      results.successful = false;
      results.thoughts.push({
        thought,
        error: error instanceof Error ? error.message : String(error),
        success: false,
      });
      break;
    }
  }

  return results;
}

// Send a JSON-RPC notification (doesn't expect a response)
async function sendJsonRpcNotification(
  serverProcess: ChildProcess,
  message: JsonRpcNotification
): Promise<void> {
  return new Promise<void>(resolve => {
    // Send the message
    const messageStr = JSON.stringify(message) + '\n';
    if (serverProcess.stdin) {
      serverProcess.stdin.write(messageStr);
    } else {
      throw new Error('Server process stdin is not available');
    }

    if (options.verbose) {
      log(`Sent notification: ${message.method}`);
    }

    // Resolve immediately - notifications don't expect responses
    resolve();
  });
}

// Send a JSON-RPC message to the server and get the response
async function sendJsonRpcMessage(
  serverProcess: ChildProcess,
  message: JsonRpcRequest
): Promise<JsonRpcResponse> {
  return new Promise<JsonRpcResponse>((resolve, reject) => {
    const { stdout, stdin } = serverProcess;
    if (!stdout?.readable || !stdin?.writable) {
      reject(new Error('Server streams are unavailable'));
      return;
    }

    const buffer = new ReadBuffer();
    const timeout = setTimeout(() => fail('Timeout waiting for server response'), 10000);
    function cleanup() {
      clearTimeout(timeout);
      stdout?.off('data', onData);
      stdout?.off('end', onEnd);
      stdin?.off('error', onEnd);
    }
    function fail(reason: string) {
      cleanup();
      reject(new Error(reason));
    }
    function onEnd() {
      fail('Server disconnected before responding');
    }
    function onData(data: Buffer) {
      try {
        buffer.append(data);
        for (let response = buffer.readMessage(); response; response = buffer.readMessage()) {
          if ('method' in response || response.id !== message.id) continue;
          cleanup();
          resolve({ ...response, id: message.id });
          return;
        }
      } catch {
        fail('Invalid JSON-RPC output from server');
      }
    }

    stdout.on('data', onData);
    stdout.once('end', onEnd);
    stdin.once('error', onEnd);
    stdin.write(JSON.stringify(message) + '\n');
  });
}

// A fresh home keeps the server's SQLite history and prompts isolated per scenario.
async function runIsolatedScenario(scenario: TestScenario): Promise<TestResult> {
  const home = await fs.promises.mkdtemp(path.join(tmpdir(), 'map-think-do-e2e-'));
  try {
    const child = await startServer(home);
    const closed = once(child, 'close');
    try {
      const results = await runTestScenario(child, scenario);
      child.stdin?.end();
      const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
      try {
        const [code] = await closed;
        if (code !== 0) {
          log('Server failed to shut down cleanly after stdin closed');
          results.successful = false;
        }
      } finally {
        clearTimeout(deadline);
      }
      return results;
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await closed;
    }
  } finally {
    await fs.promises.rm(home, { recursive: true, force: true });
  }
}

async function main() {
  try {
    // Determine which scenarios to run
    const scenariosToRun =
      options.scenario === 'all' ? Object.keys(testScenarios) : [options.scenario];

    // Validate scenarios
    if (!scenariosToRun.every(scenario => Object.hasOwn(testScenarios, scenario))) {
      log(`Error: Unknown scenario '${options.scenario}'`);
      log(`Available scenarios: ${Object.keys(testScenarios).join(', ')}`);
      process.exitCode = 1;
      return;
    }

    // Results storage for multiple scenarios
    const allResults: TestResult[] = [];
    let totalSuccessfulThoughts = 0;
    let totalThoughts = 0;

    // Run each selected scenario
    for (const scenarioKey of scenariosToRun) {
      const scenario = testScenarios[scenarioKey];
      log(`\n=== Running test scenario: ${scenario.name} ===`);
      log(scenario.description);

      const results = await runIsolatedScenario(scenario);
      allResults.push(results);

      totalSuccessfulThoughts += results.successfulThoughts;
      totalThoughts += results.totalThoughts;

      // Display individual scenario summary
      log(`\n--- ${scenario.name} Results ---`);
      log(`Successful thoughts: ${results.successfulThoughts}/${results.totalThoughts}`);
      log(`Status: ${results.successful ? 'SUCCESS' : 'FAILURE'}`);
    }

    // Save all results to file
    const combinedResults: CombinedResults = {
      timestamp: new Date().toISOString(),
      scenarios: allResults,
      totalScenarios: scenariosToRun.length,
      totalThoughts: totalThoughts,
      totalSuccessfulThoughts: totalSuccessfulThoughts,
      overallSuccess: allResults.every(result => result.successful),
    };

    fs.writeFileSync(resultFile, JSON.stringify(combinedResults, null, 2));
    log(`Results saved to ${resultFile}`);

    // Display overall summary
    log('\n=== Overall Test Results Summary ===');
    log(`Scenarios run: ${scenariosToRun.length}`);
    log(`Total thoughts: ${totalThoughts}`);
    log(`Successful thoughts: ${totalSuccessfulThoughts}/${totalThoughts}`);
    log(`Overall status: ${combinedResults.overallSuccess ? 'SUCCESS' : 'FAILURE'}`);
    if (!combinedResults.overallSuccess) process.exitCode = 1;
  } catch (error) {
    log(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  } finally {
    logStream.end();
  }
}

// Run the main function
main().catch(error => {
  log(`Fatal error: ${error instanceof Error ? error.message : String(error)}`);
  logStream.end();
  process.exit(1);
});
