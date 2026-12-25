/**
 * @fileoverview Unit tests for CognitiveOrchestrator
 *
 * Tests the cognitive orchestration system including:
 * - Thought processing and cognitive state management
 * - Plugin coordination and interventions
 * - Insight detection and recommendations
 * - Feedback and learning integration
 * - Error handling and resilience
 */

import assert from 'node:assert';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import Database from 'better-sqlite3';
import { createTestCognitiveOrchestrator } from '../src/cognitive/cognitive-orchestrator-factory.js';
import { OrchestratorConfig } from '../src/cognitive/cognitive-orchestrator.js';
import { ValidatedThoughtData } from '../src/server.js';
import { CognitiveContext } from '../src/cognitive/plugin-system.js';

// ============================================================================
// Test Utilities
// ============================================================================

function createMockThought(overrides: Partial<ValidatedThoughtData> = {}): ValidatedThoughtData {
  return {
    thought: 'This is a test thought for cognitive processing',
    thought_number: 1,
    total_thoughts: 5,
    next_thought_needed: true,
    is_revision: false,
    revises_thought: undefined,
    branch_from_thought: undefined,
    branch_id: undefined,
    needs_more_thoughts: false,
    ...overrides,
  };
}

function createMockSessionContext() {
  return {
    id: 'test-session-123',
    start_time: new Date(),
    domain: 'testing',
    objective: 'Test the cognitive orchestrator',
    total_thoughts: 0,
    revision_count: 0,
    branch_count: 0,
    confidence_level: 0.5,
    goal_achieved: false,
  };
}

// ============================================================================
// Orchestrator Creation Tests
// ============================================================================

async function testOrchestratorCreation(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();

  assert.ok(orchestrator, 'Should create orchestrator');
  assert.ok(typeof orchestrator.processThought === 'function', 'Should have processThought method');
  assert.ok(
    typeof orchestrator.getCognitiveState === 'function',
    'Should have getCognitiveState method'
  );
  assert.ok(
    typeof orchestrator.getPluginPerformance === 'function',
    'Should have getPluginPerformance method'
  );

  await orchestrator.dispose();
  console.log('  ✓ Orchestrator creation works');
}

async function testOrchestratorWithCustomConfig(): Promise<void> {
  const customConfig: Partial<OrchestratorConfig> = {
    learning_rate: 0.2,
    intervention_cooldown_ms: 500,
    adaptive_learning_enabled: true,
  };

  const orchestrator = await createTestCognitiveOrchestrator(customConfig);

  assert.ok(orchestrator, 'Should create orchestrator with custom config');

  await orchestrator.dispose();
  console.log('  ✓ Orchestrator with custom config works');
}

// ============================================================================
// Thought Processing Tests
// ============================================================================

async function testProcessThoughtReturnsResult(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();
  const thought = createMockThought();

  const result = await orchestrator.processThought(thought);

  assert.ok(result, 'Should return result');
  assert.ok(Array.isArray(result.interventions), 'Should have interventions array');
  assert.ok(Array.isArray(result.insights), 'Should have insights array');
  assert.ok(result.cognitiveState, 'Should have cognitiveState');
  assert.ok(Array.isArray(result.recommendations), 'Should have recommendations array');
  assert.ok(result.actionRanking, 'Should have structured action ranking');
  assert.ok(
    typeof result.actionRanking.primary.action === 'string',
    'Should rank a primary action'
  );

  await orchestrator.dispose();
  console.log('  ✓ Process thought returns proper result');
}

async function testInterventionsExposeActivationContext(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
  });

  const result = await orchestrator.processThought(
    createMockThought({
      thought:
        'We need a creative design alternative, but the security risk means we should validate assumptions before committing.',
    })
  );

  const interventionWithContext = result.interventions.find(
    intervention => intervention.metadata.activation_context
  );

  assert.ok(interventionWithContext, 'At least one intervention should expose activation context');
  assert.ok(
    interventionWithContext?.metadata.activation_context?.reason,
    'Activation context should include the activation reason'
  );
  assert.ok(
    Array.isArray(interventionWithContext?.metadata.activation_context?.trigger_signals),
    'Activation context should include bounded trigger signals'
  );
  assert.doesNotMatch(result.recommendations.join(' '), /engaged now because|Active intervention/);

  await orchestrator.dispose();
  console.log('  ✓ Interventions expose activation context');
}

async function testProcessThoughtUpdatesCognitiveState(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();
  const thought = createMockThought();

  const initialState = orchestrator.getCognitiveState();
  const initialThoughtCount = initialState.thought_count;

  await orchestrator.processThought(thought);

  const updatedState = orchestrator.getCognitiveState();
  assert.ok(updatedState.thought_count > initialThoughtCount, 'Thought count should increment');

  await orchestrator.dispose();
  console.log('  ✓ Process thought updates cognitive state');
}

async function testProcessThoughtGeneratesSessionId(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();
  const thought = createMockThought();

  const result = await orchestrator.processThought(thought);

  assert.ok(
    result.cognitiveState.session_id,
    'Should assign a session ID without explicit context'
  );

  await orchestrator.dispose();
  console.log('  ✓ Process thought generates session id');
}

async function testProcessMultipleThoughts(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0, // Disable cooldown for testing
  });

  for (let i = 1; i <= 5; i++) {
    const thought = createMockThought({
      thought: `Test thought number ${i}`,
      thought_number: i,
    });
    await orchestrator.processThought(thought);
  }

  const state = orchestrator.getCognitiveState();
  assert.strictEqual(state.thought_count, 5, 'Should process all 5 thoughts');

  await orchestrator.dispose();
  console.log('  ✓ Process multiple thoughts works');
}

async function testProcessThoughtWithSessionContext(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();
  const thought = createMockThought();
  const sessionContext = createMockSessionContext();

  const result = await orchestrator.processThought(thought, sessionContext);

  assert.ok(result.cognitiveState, 'Should return cognitive state');
  assert.ok(result.cognitiveState.session_id, 'Should have session ID');

  await orchestrator.dispose();
  console.log('  ✓ Process thought with session context works');
}

async function testProcessThoughtBuildsHypothesisLedger(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
    emergence_detection_enabled: true,
  });

  const result = await orchestrator.processThought(
    createMockThought({
      thought:
        'The root cause is likely stale cache invalidation because the deployment issue appears after config changes.',
    })
  );

  assert.ok(
    Array.isArray(result.cognitiveState.hypothesis_ledger),
    'Should expose hypothesis ledger'
  );
  assert.ok(
    result.cognitiveState.hypothesis_ledger.length > 0,
    'Should create a working hypothesis'
  );
  assert.match(
    result.cognitiveState.hypothesis_ledger[0].statement,
    /root cause|stale cache invalidation|deployment issue/i,
    'Should capture a concrete working hypothesis'
  );
  assert.ok(
    result.cognitiveState.hypothesis_ledger[0].next_validation_step.length > 0,
    'Should include a next validation step'
  );
  const [claim] = result.cognitiveState.hypothesis_ledger;
  assert.strictEqual(claim.status, 'active');
  assert.deepStrictEqual(claim.supporting_evidence, []);
  assert.strictEqual(claim.last_confidence_update, undefined);
  const repeat = await orchestrator.processThought(
    createMockThought({ thought: claim.statement, thought_number: 2 })
  );
  assert.deepStrictEqual(repeat.cognitiveState.hypothesis_ledger[0], {
    ...claim,
    last_updated_thought: 2,
  });

  await orchestrator.dispose();
  console.log('  ✓ Process thought builds hypothesis ledger');
}

async function testReportedEvidenceStaysSeparateFromClaim(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
    emergence_detection_enabled: true,
  });

  await orchestrator.processThought(
    createMockThought({
      thought: 'The root cause is likely stale cache invalidation after deploy.',
      thought_number: 1,
    })
  );

  const result = await orchestrator.processThought(
    createMockThought({
      thought:
        'The root cause still looks like stale cache invalidation after deploy because the issue disappears after the cache purge.',
      thought_number: 2,
    })
  );

  const matchingHypothesis = result.cognitiveState.hypothesis_ledger.find(entry =>
    /root cause|stale cache invalidation|cache purge/i.test(entry.statement)
  );

  assert.ok(matchingHypothesis);
  assert.strictEqual(matchingHypothesis.status, 'active');
  assert.doesNotMatch(matchingHypothesis.statement, /cache purge/);
  assert.deepStrictEqual(matchingHypothesis.supporting_evidence, [
    {
      observation: 'the issue disappears after the cache purge.',
      thought_number: 2,
      source: 'wording',
    },
  ]);
  assert.strictEqual(matchingHypothesis.last_confidence_update, undefined);

  for (const [index, reason] of [
    'the timeout no longer occurs after a purge',
    'the timeout does not disappear after a purge',
    'the timeout still occurs without caching',
  ].entries()) {
    const ambiguous = await orchestrator.processThought(
      createMockThought({
        thought: `The root cause is likely stale cache invalidation after deploy because ${reason}.`,
        thought_number: index + 3,
      })
    );
    assert.deepStrictEqual(ambiguous.cognitiveState.hypothesis_ledger, [matchingHypothesis]);
  }

  await orchestrator.dispose();
  console.log('  ✓ Reported evidence stays separate from the claim');
}

async function testEvidenceLifecycle(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();
  try {
    const initial = await orchestrator.processThought(
      createMockThought({ thought: 'Hypothesis: the queue delays delivery.' })
    );
    const [claim] = initial.cognitiveState.hypothesis_ledger;
    const evidence = { hypothesis_id: claim.id, relation: 'contradicts' } as const;
    for (const n of [2, 3, 4, 5]) {
      const result = await orchestrator.processThought(
        createMockThought({
          thought: `Queue empty for ${n} minutes during delay.`,
          thought_number: n,
          evidence,
        })
      );
      assert.match(
        result.actionRanking.primary.action,
        new RegExp(`counterexample from step ${n}`)
      );
      result.cognitiveState.hypothesis_ledger[0].contradicting_evidence[0].thought_number = 99;
    }
    const [current] = orchestrator.getCognitiveState().hypothesis_ledger;
    assert.deepStrictEqual(
      current.contradicting_evidence.map(item => item.thought_number),
      [3, 4, 5]
    );
    const mismatch = await orchestrator.processThought(
      createMockThought({ thought: '(0,4) expected 1, got 0', thought_number: 6, evidence })
    );
    assert.ok(mismatch.actionRanking.primary.signals.includes('test_mismatch'));
    assert.match(mismatch.actionRanking.fallback?.action ?? '', /counterexample from step 6/);
    assert.match(mismatch.actionRanking.do_not_do_yet?.action ?? '', /step 1/);
    assert.deepStrictEqual(mismatch.recommendations, [mismatch.actionRanking.primary.action]);
    assert.strictEqual(mismatch.cognitiveState.hypothesis_ledger[0].status, 'challenged');

    const replacement = await orchestrator.processThought(
      createMockThought({
        thought: 'The receiver delays delivery.',
        thought_number: 7,
        is_revision: true,
        revises_thought: 1,
      })
    );
    const [revised] = replacement.cognitiveState.hypothesis_ledger;
    assert.notStrictEqual(revised.id, claim.id);
    assert.strictEqual(revised.created_at_thought, 7);
    assert.deepStrictEqual(revised.contradicting_evidence, []);
    await assert.rejects(
      orchestrator.processThought(createMockThought({ thought_number: 8, evidence })),
      /current ledger/i
    );
    assert.deepStrictEqual(orchestrator.getCognitiveState().hypothesis_ledger, [revised]);
  } finally {
    await orchestrator.dispose();
  }
}

async function testRevisionThoughtUpdatesHypothesisLedger(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
    emergence_detection_enabled: true,
  });

  await orchestrator.processThought(
    createMockThought({
      thought: 'The root cause appears to be stale cache invalidation after deploy.',
      thought_number: 1,
    })
  );

  await orchestrator.processThought(
    createMockThought({
      thought: 'We assume the upstream queue exhausted its retry budget.',
      thought_number: 2,
    })
  );
  const revisionResult = await orchestrator.processThought(
    createMockThought({
      thought: 'Revision: the earlier assumption was wrong because retries still fail.',
      thought_number: 3,
      is_revision: true,
      revises_thought: 1,
    })
  );

  const matchingHypothesis = revisionResult.cognitiveState.hypothesis_ledger.find(entry =>
    /root cause|cache/i.test(entry.statement)
  );

  assert.ok(matchingHypothesis, 'Should keep the revised hypothesis in the ledger');
  assert.strictEqual(matchingHypothesis.status, 'challenged');
  assert.deepStrictEqual(matchingHypothesis.contradicting_evidence, [
    { observation: 'retries still fail.', thought_number: 3, source: 'revision' },
  ]);
  const { primary } = revisionResult.actionRanking;
  assert.match(primary.rationale, /step 3.*contradicts.*step 1/i);
  assert.match(primary.action, /counterexample.*step 3/i);
  assert.strictEqual(primary.action, matchingHypothesis.next_validation_step);
  assert.deepStrictEqual(revisionResult.recommendations, [primary.action]);
  const other = revisionResult.cognitiveState.hypothesis_ledger.find(entry =>
    entry.statement.includes('queue')
  );
  assert.strictEqual(other?.status, 'active');
  assert.deepStrictEqual(other.contradicting_evidence, []);
  assert.strictEqual(matchingHypothesis.last_confidence_update, undefined);

  await orchestrator.dispose();
  console.log('  ✓ Revision thought updates hypothesis ledger');
}

async function testRecommendationsPrioritizeTopHypothesis(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
    emergence_detection_enabled: true,
  });

  const result = await orchestrator.processThought(
    createMockThought({
      thought:
        'This likely indicates that a background migration is blocking startup because the timeout appears after schema changes.',
    })
  );

  const [claim] = result.cognitiveState.hypothesis_ledger;
  assert.deepStrictEqual(result.recommendations, [result.actionRanking.primary.action]);
  assert.strictEqual(result.recommendations[0], claim.next_validation_step);
  assert.match(result.recommendations[0], /step 1/i);

  await orchestrator.dispose();
  console.log('  ✓ Recommendations prioritize top hypothesis');
}

async function testActionRankingPrioritizesTopHypothesisValidation(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
    emergence_detection_enabled: true,
  });

  const result = await orchestrator.processThought(
    createMockThought({
      thought:
        'This likely indicates that a background migration is blocking startup because the timeout appears after schema changes.',
    })
  );

  assert.match(
    result.actionRanking.primary.action,
    /same input|same case/i,
    'A causal claim should get a controlled comparison'
  );
  assert.ok(
    result.actionRanking.primary.signals.some(signal => signal.startsWith('hypothesis:')),
    'Primary action should carry hypothesis-derived signals'
  );

  await orchestrator.dispose();
  console.log('  ✓ Action ranking prioritizes top hypothesis validation');
}

async function testPersonaMetadataIsNotEvidence(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
  });

  const result = await orchestrator.processThought(
    createMockThought({
      thought:
        'We need a creative design alternative, but the security risk means we should validate assumptions before committing.',
    })
  );

  const personaIntervention = result.interventions.find(
    intervention =>
      intervention.metadata.plugin_id === 'persona' && intervention.metadata.decision_focus
  );

  assert.ok(
    personaIntervention,
    'Should include a persona intervention with structured tradeoff metadata'
  );
  assert.deepStrictEqual(result.recommendations, ['No recommendation.']);
  assert.ok(!result.actionRanking.primary.signals.includes('persona_tradeoff'));

  await orchestrator.dispose();
  console.log('  ✓ Persona metadata alone does not justify a recommendation');
}

async function testProcessRevisionThought(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
  });

  // Process initial thought
  const initialThought = createMockThought({ thought: 'Initial approach to the problem' });
  await orchestrator.processThought(initialThought);

  // Process revision
  const revisionThought = createMockThought({
    thought: 'Revised approach after reconsidering the problem',
    thought_number: 2,
    is_revision: true,
    revises_thought: 1,
  });
  const result = await orchestrator.processThought(revisionThought);

  assert.ok(result, 'Should process revision thought');

  await orchestrator.dispose();
  console.log('  ✓ Process revision thought works');
}

async function testProcessBranchingThought(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
  });

  // Process main thought
  const mainThought = createMockThought({ thought: 'Main line of reasoning' });
  await orchestrator.processThought(mainThought);

  // Process branch
  const branchThought = createMockThought({
    thought: 'Alternative approach to explore',
    thought_number: 2,
    branch_from_thought: 1,
    branch_id: 'alt-approach-1',
  });
  const result = await orchestrator.processThought(branchThought);

  assert.match(result.actionRanking.primary.action, /step 1.*step 2/i);
  assert.deepStrictEqual(result.recommendations, [result.actionRanking.primary.action]);

  await orchestrator.dispose();
  console.log('  ✓ Process branching thought works');
}

// ============================================================================
// Cognitive State Tests
// ============================================================================

async function testGetCognitiveState(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();

  const state = orchestrator.getCognitiveState();

  assert.ok(typeof state.session_id === 'string', 'Should have session_id');
  assert.ok(typeof state.thought_count === 'number', 'Should have thought_count');
  assert.ok(typeof state.current_complexity === 'number', 'Should have current_complexity');
  assert.ok(typeof state.reasoning_mode === 'string', 'Should have reasoning_mode');
  assert.ok(Array.isArray(state.recent_mode_shifts), 'Should have recent_mode_shifts');
  assert.ok(
    typeof state.metacognitive_awareness === 'number',
    'Should have metacognitive_awareness'
  );
  assert.ok(typeof state.curiosity_level === 'number', 'Should have curiosity_level');
  assert.ok(typeof state.frustration_level === 'number', 'Should have frustration_level');
  assert.ok(typeof state.engagement_level === 'number', 'Should have engagement_level');
  assert.ok(typeof state.cognitive_flexibility === 'number', 'Should have cognitive_flexibility');
  assert.ok(typeof state.insight_potential === 'number', 'Should have insight_potential');
  assert.ok(
    typeof state.breakthrough_likelihood === 'number',
    'Should have breakthrough_likelihood'
  );
  assert.ok(Array.isArray(state.confidence_trajectory), 'Should have confidence_trajectory');

  await orchestrator.dispose();
  console.log('  ✓ Get cognitive state returns valid structure');
}

async function testCognitiveStateImmutability(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();

  const state1 = orchestrator.getCognitiveState();
  const state2 = orchestrator.getCognitiveState();

  // Should return copies, not the same object
  assert.notStrictEqual(state1, state2, 'Should return different objects');
  assert.strictEqual(state1.session_id, state2.session_id, 'Session ID should match');

  // Modify state1, should not affect state2
  (state1 as any).thought_count = 999;
  assert.notStrictEqual(
    state1.thought_count,
    state2.thought_count,
    'Modification should not affect other copies'
  );

  await orchestrator.dispose();
  console.log('  ✓ Cognitive state is immutable');
}

// ============================================================================
// Intervention Cooldown Tests
// ============================================================================

const designChoice =
  'We need a creative design alternative, but the security risk means we should validate assumptions before committing.';

async function testInterventionCooldown(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 60000,
    max_concurrent_interventions: 4,
  });

  const thought1 = createMockThought({ thought: designChoice });
  const result1 = await orchestrator.processThought(thought1);
  assert.ok(result1.interventions.length > 0, 'First thought should trigger an intervention');

  // Immediately process second thought - should be in cooldown
  const thought2 = createMockThought({
    thought: designChoice + '\n(0,4) expected 1, got 0\n(1,4) expected 1, got 1',
    thought_number: 2,
  });
  const result2 = await orchestrator.processThought(thought2);

  await orchestrator.dispose();
  assert.strictEqual(result2.interventions.length, 0);
  assert.ok(result2.actionRanking.primary.signals.includes('test_mismatch'));
  assert.match(result2.recommendations[0], /failing check 1 of 2/i);
  console.log('  ✓ Intervention cooldown works');
}

async function testSessionAttribution(): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'mtd-session-'));
  const client = new Client({ name: 'session-test', version: '1' });
  let db: Database.Database | undefined;
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL('../index.js', import.meta.url))],
        cwd: home,
        env: { HOME: home, USERPROFILE: home },
        stderr: 'ignore',
      })
    );
    db = new Database(join(home, '.map-think-do', 'memory.db'), { fileMustExist: true });
    async function call(name: string, args: Record<string, unknown>) {
      const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
      assert.strictEqual(result.isError, false);
      const block = result.content[0];
      assert.ok(block.type === 'text');
      return JSON.parse(block.text);
    }
    const step = (thought: string, thought_number: number, next_thought_needed: boolean) =>
      call('map-think-do', { thought, thought_number, total_thoughts: 2, next_thought_needed });
    const feedback = (session_id: string) =>
      call('map-think-do-feedback', { session_id, outcome: 'failure', score: 0 });
    const first = await step(designChoice, 1, true);
    const [intervention] = first.cognitive_interventions;
    assert.strictEqual(intervention.metadata.plugin_id, 'persona');
    assert.ok(intervention.metadata.activation_context.reason);
    assert.ok(intervention.metadata.decision_focus.primary_action);
    assert.deepStrictEqual(first.cognitive_state, { thought_count: 1 });
    assert.doesNotMatch(
      JSON.stringify(first),
      /"[^"]*(confidence|awareness|breakthrough|pressure|flexibility|insight_potential|estimated_impact|priority|score)[^"]*":|a promising idea|phase5-integration/i
    );
    const second = await step('(0,4) expected 1, got 0\n(1,4) expected 1, got 1', 2, false);
    assert.strictEqual(second.session_id, first.session_id);
    assert.strictEqual(second.thought_history_length, 2);
    assert.deepStrictEqual(
      db.prepare('SELECT thought_number FROM thoughts ORDER BY rowid').pluck().all(),
      [1, 2]
    );
    assert.ok(second.action_ranking.primary.signals.includes('test_mismatch'));
    assert.strictEqual(second.action_ranking.status, 'recommended');
    assert.deepStrictEqual(second.ai_recommendations, [second.action_ranking.primary.action]);
    assert.strictEqual(second.action_ranking.fallback, undefined);
    assert.strictEqual(second.action_ranking.do_not_do_yet, undefined);

    // Force a timestamp tie as can happen with rapid consecutive calls.
    db.prepare('UPDATE thoughts SET timestamp = ?').run(new Date().toISOString());
    const fresh = await step(designChoice, 1, true);
    assert.notStrictEqual(fresh.session_id, first.session_id);
    assert.strictEqual(fresh.thought_history_length, 1);
    assert.strictEqual(fresh.cognitive_state.thought_count, 1);
    assert.ok(fresh.cognitive_interventions.length);
    assert.doesNotMatch(JSON.stringify(fresh.cognitive_interventions), /memory_match/);
    assert.strictEqual((await feedback(first.session_id)).outcome_persisted, true);
    assert.strictEqual((await feedback('unknown-session')).outcome_persisted, false);
    const [last, outcome] = await Promise.all([
      step('The root cause is definitely stale data because I am sure.', 2, false),
      feedback(fresh.session_id),
    ]);
    assert.deepStrictEqual(last.cognitive_state, { thought_count: 2 });
    const [hypothesis] = last.hypothesis_ledger;
    assert.match(hypothesis.statement, /stale data/);
    assert.ok(hypothesis.next_validation_step);
    assert.deepStrictEqual(hypothesis.supporting_evidence, []);
    assert.doesNotMatch(JSON.stringify(last), /confidence|breakthrough|metacognitive/i);
    assert.strictEqual(outcome.outcome_persisted, true);
    const links = db
      .prepare(
        'SELECT t.thought_number FROM outcomes o JOIN thoughts t ON o.thought_id = t.id AND o.session_id = t.session_id ORDER BY o.rowid'
      )
      .pluck()
      .all();
    assert.deepStrictEqual(links, [2, 2]);

    // Simulate failures after each initial INSERT, in the isolated store.
    db.exec(
      "CREATE TRIGGER deny_result BEFORE UPDATE OF success ON thoughts BEGIN SELECT RAISE(ABORT, 'test failure'); END"
    );
    assert.strictEqual((await feedback(fresh.session_id)).outcome_persisted, false);
    assert.strictEqual(db.prepare('SELECT count(*) FROM outcomes').pluck().get(), 2);
    db.exec('DROP TRIGGER deny_result');
    const active = await step('Begin a separate task', 1, true);
    db.exec(
      "CREATE TRIGGER deny_count BEFORE UPDATE OF total_thoughts ON sessions BEGIN SELECT RAISE(ABORT, 'test failure'); END"
    );
    const rejected = await client.callTool({
      name: 'map-think-do',
      arguments: {
        thought: 'Uncommitted',
        thought_number: 2,
        total_thoughts: 2,
        next_thought_needed: false,
      },
    });
    assert.strictEqual(rejected.isError, true);
    db.exec('DROP TRIGGER deny_count');
    assert.strictEqual(
      db
        .prepare('SELECT count(*) FROM thoughts WHERE session_id = ?')
        .pluck()
        .get(active.session_id),
      1
    );
    const retry = await step('Start over', 1, false);
    assert.notStrictEqual(retry.session_id, active.session_id);
    assert.strictEqual(retry.cognitive_state.thought_count, 1);
    assert.strictEqual(retry.action_ranking.status, 'abstained');
    assert.deepStrictEqual(retry.ai_recommendations, ['No recommendation.']);
    assert.deepStrictEqual(retry.action_ranking.primary.signals, []);

    const alternatives =
      'Hypothesis: stale cache entries cause retry failures. Hypothesis: stale queue entries cause retry failures.';
    const claims = await step(alternatives, 1, false);
    assert.strictEqual(claims.hypothesis_ledger.length, 2);
    const [cache, queue] = claims.hypothesis_ledger;
    assert.notStrictEqual(cache.id, queue.id);
    const report = {
      thought: 'Draining the queue restored delivery.',
      thought_number: 2,
      total_thoughts: 3,
      next_thought_needed: true,
      evidence: { hypothesis_id: queue.id, relation: 'supports' },
    };
    const supported = await call('map-think-do', report);
    assert.strictEqual(supported.session_id, claims.session_id);
    assert.match(supported.action_ranking.primary.action, /control/i);
    assert.doesNotMatch(supported.ai_recommendations.join(' '), /converge/i);
    const counter = {
      ...report,
      thought: 'Retries still failed because delivery timed out with an empty queue.',
      thought_number: 3,
      next_thought_needed: false,
      evidence: { hypothesis_id: queue.id, relation: 'contradicts' },
    };
    const mixed = await call('map-think-do', counter);
    const [contested, untouched] = mixed.hypothesis_ledger;
    assert.strictEqual(mixed.hypothesis_ledger.length, 2);
    assert.deepStrictEqual(untouched, cache);
    assert.strictEqual(contested.id, queue.id);
    assert.strictEqual(contested.status, 'contested');
    assert.deepStrictEqual(contested.supporting_evidence, [report.thought]);
    assert.deepStrictEqual(contested.contradicting_evidence, [counter.thought]);
    assert.deepStrictEqual(contested.evidence_sources, {
      supports: [{ thought_number: 2, source: 'explicit' }],
      contradicts: [{ thought_number: 3, source: 'explicit' }],
    });
    assert.strictEqual(mixed.reasoning_mode, 'validation');
    assert.match(mixed.action_ranking.primary.action, /steps 2 and 3.*same input/i);
    assert.match(mixed.action_ranking.primary.rationale, /step 2.*supports.*step 3.*contradicts/i);
    assert.doesNotMatch(mixed.ai_recommendations.join(' '), /converge/i);

    const duplicate = await call('map-think-do', { ...counter, thought_number: 4 });
    assert.deepStrictEqual(duplicate.hypothesis_ledger[0], contested);
    const count = db.prepare('SELECT count(*) FROM thoughts').pluck();
    const before = count.get();
    const next = { ...counter, thought_number: 5 };
    for (const invalid of [
      { ...counter, thought_number: 2, thought: 'Another delayed delivery.' },
      { ...next, thought: report.thought },
      { ...next, thought: queue.statement },
      { ...next, thought: 'x'.repeat(501) },
      { ...next, is_revision: true, revises_thought: 1 },
      { ...next, branch_id: 'other', branch_from_thought: 1 },
      { ...next, evidence: { ...counter.evidence, extra: true } },
      { ...next, evidence: { ...counter.evidence, relation: 'proves' } },
    ]) {
      assert.strictEqual(
        (await client.callTool({ name: 'map-think-do', arguments: invalid })).isError,
        true
      );
    }
    assert.strictEqual(count.get(), before);
    const restarted = await step(alternatives, 1, true);
    assert.notStrictEqual(restarted.hypothesis_ledger[1].id, queue.id);
    assert.strictEqual(
      (await client.callTool({ name: 'map-think-do', arguments: counter })).isError,
      true
    );
    assert.strictEqual(count.get(), Number(before) + 1);
  } finally {
    db?.close();
    try {
      await client.close();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }
}

// ============================================================================
// Plugin Performance Tests
// ============================================================================

async function testGetPluginPerformance(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();

  const performance = orchestrator.getPluginPerformance();

  assert.ok(typeof performance === 'object', 'Should return object');
  // Plugin performance should have entries for registered plugins
  // Even if empty, it should be a valid object

  await orchestrator.dispose();
  console.log('  ✓ Get plugin performance returns valid structure');
}

// ============================================================================
// Insight History Tests
// ============================================================================

async function testGetInsightHistory(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    emergence_detection_enabled: true,
    insight_cultivation_enabled: true,
  });

  const history = orchestrator.getInsightHistory();

  assert.ok(Array.isArray(history), 'Should return array');

  await orchestrator.dispose();
  console.log('  ✓ Get insight history works');
}

// ============================================================================
// Event Emission Tests
// ============================================================================

async function testThoughtProcessedEvent(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();

  let eventData: any = null;
  orchestrator.on('thought_processed', data => {
    eventData = data;
  });

  const thought = createMockThought();
  await orchestrator.processThought(thought);

  assert.ok(eventData, 'Event should be emitted');
  assert.ok(eventData.thought, 'Event should have thought');
  assert.ok(eventData.interventions !== undefined, 'Event should have interventions');
  assert.ok(eventData.insights !== undefined, 'Event should have insights');
  assert.ok(eventData.cognitiveState, 'Event should have cognitiveState');
  assert.ok(typeof eventData.processing_time === 'number', 'Event should have processing_time');

  await orchestrator.dispose();
  console.log('  ✓ Thought processed event fires correctly');
}

async function testConfigUpdatedEvent(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();

  let eventData: any = null;
  orchestrator.on('config_updated', data => {
    eventData = data;
  });

  orchestrator.updateConfig({ learning_rate: 0.25 });

  assert.ok(eventData, 'Config updated event should fire');
  assert.strictEqual(eventData.learning_rate, 0.25, 'Should have updated learning rate');

  await orchestrator.dispose();
  console.log('  ✓ Config updated event fires correctly');
}

// ============================================================================
// Configuration Update Tests
// ============================================================================

async function testUpdateConfig(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    learning_rate: 0.1,
  });

  orchestrator.updateConfig({
    learning_rate: 0.3,
    intervention_cooldown_ms: 2000,
  });

  // Config is updated internally - verify via event or behavior
  let eventFired = false;
  orchestrator.on('config_updated', () => {
    eventFired = true;
  });

  orchestrator.updateConfig({ learning_rate: 0.35 });
  assert.ok(eventFired, 'Config update should emit event');

  await orchestrator.dispose();
  console.log('  ✓ Update config works');
}

// ============================================================================
// Reset Tests
// ============================================================================

async function testReset(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
  });

  // Process some thoughts to build up state
  for (let i = 1; i <= 3; i++) {
    await orchestrator.processThought(createMockThought({ thought_number: i }));
  }

  const stateBeforeReset = orchestrator.getCognitiveState();
  assert.strictEqual(stateBeforeReset.thought_count, 3, 'Should have 3 thoughts before reset');

  await orchestrator.reset();

  // Reset clears local buffers (intervention history, insight history, thought output)
  // Note: StateTracker is a singleton, so thought_count persists within same container
  // The reset still clears local orchestrator state
  const insightsAfter = orchestrator.getInsightHistory().length;
  assert.strictEqual(insightsAfter, 0, 'Insight history should be cleared');

  await orchestrator.dispose();
  console.log('  ✓ Reset clears orchestrator buffers');
}

// ============================================================================
// Feedback Tests
// ============================================================================

async function testProvideFeedback(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
  });

  const thought = createMockThought();
  const result = await orchestrator.processThought(thought);

  // Create a mock context for feedback
  const mockContext: CognitiveContext = {
    current_thought: thought.thought,
    thought_history: [],
    session: {},
    domain: 'testing',
    complexity: 5,
    urgency: 'medium',
    confidence_level: 0.6,
    available_tools: [],
    similar_past_sessions: [],
    success_patterns: [],
    failure_patterns: [],
    curiosity_level: 0.5,
    frustration_level: 0.2,
    engagement_level: 0.7,
    metacognitive_awareness: 0.6,
    self_doubt_level: 0.3,
    creative_pressure: 0.4,
    last_thought_output: '',
    context_trace: [],
  };

  // Should not throw
  await orchestrator.provideFeedback(result.interventions, 'success', 0.85, mockContext);
  await orchestrator.provideFeedback(result.interventions, 'failure', 0.2, mockContext);
  await orchestrator.provideFeedback(result.interventions, 'partial', 0.5, mockContext);

  await orchestrator.dispose();
  console.log('  ✓ Provide feedback works');
}

async function testRecordReasoningOutcome(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
  });

  const thought = createMockThought();
  await orchestrator.processThought(thought);
  const sessionId = orchestrator.getCognitiveState().session_id;

  // Applying the feedback signal should never throw, for any outcome value.
  orchestrator.recordReasoningOutcome({ sessionId, outcome: 'success', outcomeScore: 0.9 });
  orchestrator.recordReasoningOutcome({ sessionId, outcome: 'failure', outcomeScore: 0.1 });
  orchestrator.recordReasoningOutcome({ sessionId, outcome: 'partial', outcomeScore: 0.5 });

  // Cognitive state remains coherent after feedback.
  const state = orchestrator.getCognitiveState();
  assert.equal(state.session_id, sessionId, 'session id stays stable after feedback');

  await orchestrator.dispose();
  console.log('  ✓ Record reasoning outcome closes the feedback loop');
}

// ============================================================================
// Error Handling Tests
// ============================================================================

async function testProcessThoughtWithInvalidData(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();

  // Process with minimal valid data
  const minimalThought: ValidatedThoughtData = {
    thought: '',
    thought_number: 0,
    total_thoughts: 0,
    next_thought_needed: false,
  };

  // Should not throw - error boundary should catch and return fallback
  const result = await orchestrator.processThought(minimalThought);
  assert.ok(result, 'Should return result even for edge case input');

  await orchestrator.dispose();
  console.log('  ✓ Process thought handles edge cases gracefully');
}

// ============================================================================
// Disposal Tests
// ============================================================================

async function testDisposal(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();

  // Process a thought first
  await orchestrator.processThought(createMockThought());

  // Should not throw
  await orchestrator.dispose();

  // Calling dispose again should also not throw
  await orchestrator.dispose();

  console.log('  ✓ Disposal works correctly');
}

async function testDestroyAlias(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();

  // destroy() should work as alias for dispose()
  await orchestrator.destroy();

  console.log('  ✓ Destroy alias works');
}

// ============================================================================
// State Service Integration Tests
// ============================================================================

async function testGetUnifiedState(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();

  const state = orchestrator.getUnifiedState();

  assert.ok(state, 'Should return unified state');
  assert.ok(typeof state.version === 'number', 'Should have version');
  assert.ok(state.lastUpdated instanceof Date, 'Should have lastUpdated date');

  await orchestrator.dispose();
  console.log('  ✓ Get unified state works');
}

async function testGetSystemHealth(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();

  const health = orchestrator.getSystemHealth();

  assert.ok(health, 'Should return health info');
  assert.ok(
    ['healthy', 'degraded', 'critical'].includes(health.overall),
    'Should have valid overall status'
  );
  assert.ok(health.components, 'Should have components object');
  assert.ok(
    ['healthy', 'degraded', 'critical'].includes(health.components.cognitive),
    'Should have cognitive health'
  );
  assert.ok(
    ['healthy', 'degraded', 'critical'].includes(health.components.plugins),
    'Should have plugins health'
  );

  await orchestrator.dispose();
  console.log('  ✓ Get system health works');
}

async function testGetStateStats(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();

  const stats = orchestrator.getStateStats();

  assert.ok(stats, 'Should return stats');
  assert.ok(typeof stats.totalUpdates === 'number', 'Should have totalUpdates');
  assert.ok(typeof stats.historySize === 'number', 'Should have historySize');
  assert.ok(typeof stats.version === 'number', 'Should have version');
  assert.ok(stats.lastUpdated instanceof Date, 'Should have lastUpdated');

  await orchestrator.dispose();
  console.log('  ✓ Get state stats works');
}

// ============================================================================
// Complexity and Urgency Detection Tests
// ============================================================================

async function testComplexityDetection(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
  });

  // Simple thought
  const simpleThought = createMockThought({ thought: 'Hello world' });
  await orchestrator.processThought(simpleThought);
  const simpleState = orchestrator.getCognitiveState();

  await orchestrator.reset();

  // Complex thought with keywords
  const complexThought = createMockThought({
    thought:
      'We need to integrate multiple complex systems with various architectural components and coordinate their interactions',
    thought_number: 1,
  });
  await orchestrator.processThought(complexThought);
  const complexState = orchestrator.getCognitiveState();

  assert.ok(
    complexState.current_complexity >= simpleState.current_complexity,
    'Complex thought should have higher or equal complexity'
  );

  await orchestrator.dispose();
  console.log('  ✓ Complexity detection works');
}

async function testUrgencyRecommendations(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
  });

  // Urgent thought
  const urgentThought = createMockThought({
    thought: 'This is urgent and critical - we need an immediate solution ASAP',
  });

  await orchestrator.processThought(urgentThought);
  // Should complete without error - urgency is handled internally

  await orchestrator.dispose();
  console.log('  ✓ Urgency handling works');
}

async function testPhase5StaysInactiveForRoutineThoughts(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
    max_concurrent_interventions: 4,
  });

  const result = await orchestrator.processThought(
    createMockThought({ thought: 'List the next practical step for this small fix' })
  );

  assert.ok(
    !result.interventions.some(
      intervention => intervention.metadata.plugin_id === 'phase5-integration'
    ),
    'Routine thoughts should not trigger advanced reasoning integration'
  );

  await orchestrator.dispose();
  console.log('  ✓ Phase 5 stays inactive for routine thoughts');
}

async function testDemandingThoughtDoesNotSimulateAnalysis(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
    max_concurrent_interventions: 4,
  });

  const result = await orchestrator.processThought(
    createMockThought({
      thought:
        'We urgently need to integrate multiple complex systems and coordinate a creative architecture under pressure',
      total_thoughts: 2,
    })
  );

  assert.ok(!('phase5-integration' in orchestrator.getPluginPerformance()));
  assert.doesNotMatch(JSON.stringify(result.interventions), /phase5-integration/);
  assert.doesNotMatch(result.recommendations.join(' '), /awareness|frustration|breakthrough/i);
  assert.strictEqual(
    result.cognitiveState.reasoning_mode,
    'exploration',
    'Pressure is not certainty'
  );

  await orchestrator.dispose();
  console.log('  ✓ Demanding thoughts do not trigger simulated analysis');
}

async function testRevisionComparesReferencedSteps(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
  });

  await orchestrator.processThought(
    createMockThought({ thought: 'Initial plan for the investigation' })
  );

  const result = await orchestrator.processThought(
    createMockThought({
      thought: 'Maybe we should revise this approach immediately because I am unsure',
      thought_number: 2,
      is_revision: true,
      revises_thought: 1,
    })
  );

  assert.deepStrictEqual(result.recommendations, [result.actionRanking.primary.action]);
  assert.match(result.recommendations[0], /step 1.*step 2/i);
  assert.doesNotMatch(result.recommendations[0], /deadline|converge/i);

  await orchestrator.dispose();
  console.log('  ✓ Revision compares the referenced steps');
}

async function testAdviceUsesLatestTestResults(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();
  const batch = '(private_label) expected 5, got 5\n(2) expected 10, got 9';
  try {
    const first = await orchestrator.processThought(createMockThought({ thought: batch }));
    assert.ok(first.actionRanking.primary.signals.includes('test_mismatch'));
    assert.strictEqual(first.recommendations[0], 'First failing check 2 of 2.');
    assert.deepStrictEqual(first.actionRanking.primary.test_failures, {
      first: 2,
      count: 1,
      total: 2,
      checks: [2],
    });
    assert.strictEqual(first.recommendations[0], first.actionRanking.primary.action);
    assert.doesNotMatch(first.recommendations.join(' '), /private_label/);

    const retry = await orchestrator.processThought(
      createMockThought({
        thought_number: 2,
        thought: batch + '\nRetry\nExpected: true\r\nReceived: false',
      })
    );
    assert.strictEqual(retry.recommendations[0], 'First failing check 1 of 1.');
    assert.doesNotMatch(retry.recommendations.join(' '), /Top hypothesis|converge/);

    const mixed = await orchestrator.processThought(
      createMockThought({
        thought_number: 3,
        thought: 'expected false, got 0\nexpected 12, got 4',
        repair_hints: true,
      })
    );
    assert.match(mixed.recommendations[0], /check 1 of 2.*return type/i);

    const failing = '(0) expected 1, got NaN\n(1) expected 0, got Infinity';
    for (const thought_number of [4, 5]) {
      const result = await orchestrator.processThought(
        createMockThought({
          thought: failing,
          thought_number,
          total_thoughts: 10,
          repair_hints: true,
        })
      );
      assert.match(result.recommendations[0], /check 1 of 2.*non-finite/i);
      assert.strictEqual(
        result.recommendations.some(line => line.includes('highly similar to a recent step')),
        thought_number === 5
      );
    }

    let step = 6;
    for (const thought of [
      batch + '\nRetry\n(2) expected 10, got 10',
      'Expected: 1.0\nReceived: 1',
      'I expected 3, got 2 quotes for the job',
      'Expected: 5\nReceived: 2 trailing text',
      'Expected: 42\nReceived: 40\nAll tests passed',
    ]) {
      const result = await orchestrator.processThought(
        createMockThought({ thought_number: step++, total_thoughts: 10, thought })
      );
      assert.ok(!result.actionRanking.primary.signals.includes('test_mismatch'));
    }
  } finally {
    await orchestrator.dispose();
  }
}

async function testFailureSummary(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();
  const report = async (thought: string, thought_number: number) => {
    const result = await orchestrator.processThought(
      createMockThought({ thought, thought_number, next_thought_needed: false })
    );
    return result.actionRanking.primary;
  };
  try {
    const failed = 'Expected: 1\nReceived: 0';
    const rows = [failed, ...Array(30).fill('expected true, got true'), failed];
    const full = await report(rows.join('\n'), 1);
    assert.deepStrictEqual(full.test_failures, { first: 1, count: 2, total: 32, checks: [1, 32] });
    const large = await report([...rows, failed].join('\n'), 2);
    assert.deepStrictEqual(large.test_failures, { first: 1, count: 3, total: 33 });
    assert.strictEqual(large.action, 'First failing check 1 of 33.');

    const baseline = '(1) returned 0, expected 1, before 1.';
    const multiple = await report(baseline + '\n(2) returned 1, expected 0, before 0.', 3);
    assert.strictEqual(multiple.action, 'First failing check 1 of 2. Checks 1, 2 regressed.');
    const mixed = await report(baseline + '\n(2) returned 1, expected 0.', 4);
    assert.strictEqual(mixed.repair_comparison, undefined);
    assert.deepStrictEqual(mixed.test_failures?.checks, [1, 2]);
    assert.strictEqual(mixed.action, 'First failing check 1 of 2.');
    const resolved = await report(baseline + '\nRetry\n(1) returned 1, expected 1, before 1.', 5);
    assert.strictEqual(resolved.test_failures, undefined);
    assert.strictEqual(resolved.repair_comparison, undefined);
  } finally {
    await orchestrator.dispose();
  }
}

async function testRepairFeedback(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();
  let step = 0;
  async function review(thought: string) {
    const result = await orchestrator.processThought(
      createMockThought({ thought, thought_number: ++step, total_thoughts: 30, repair_hints: true })
    );
    const primary = result.actionRanking.primary;
    assert.strictEqual(result.recommendations[0], primary.action);
    assert.doesNotMatch(JSON.stringify(primary), /78213|98765|privateRate/);
    return primary;
  }

  try {
    const retry = await review(
      '(6,4,2) returned 3, expected 2, before 2.\n(7,4,2) returned 3, expected 3, before 2.'
    );
    assert.deepStrictEqual(retry.signals, ['test_mismatch']);
    assert.match(retry.action, /check 1.*used to pass.*fixed check 2/i);
    assert.match(retry.action, /same output.*different results.*argument 1/i);
    assert.deepStrictEqual(retry.repair_comparison, {
      regressed: [1],
      fixed: [2],
      still_passing: [],
      unchanged_failures: [],
      changed_failures: [],
    });

    const unchanged = await review(
      '(78213) returned 98765, expected 0, before 98765.\n(1) returned 1, expected 1, before 1.'
    );
    assert.match(unchanged.action, /unchanged on every reported input.*check 2.*reaches the edit/i);
    assert.match(
      (await review('(1) returned 0, expected 1, before 0.')).action,
      /same wrong result/i
    );
    const overshot = await review(
      '(8,6,10) returned 12, expected 10, before 6.\n(2,4,10) returned 0, expected 4, before 4.'
    );
    assert.match(overshot.action, /past the target.*check 2.*used to pass/i);
    assert.match(overshot.action, /opposite directions/i);
    const raw = await review('(4,4) returned 1, expected 2.\r\n(4,2) returned 2, expected 2.');
    assert.match(raw.action, /failing check 1 of 2.*argument 2.*stay fixed/i);
    assert.strictEqual(raw.repair_comparison, undefined);
    const mixed = await review(
      [
        '(1) returned 0, expected false, before false.',
        '(2) returned false, expected false, before 0.',
        '(3) returned true, expected true, before true.',
        '(4) returned true, expected false, before true.',
        '(5) returned 1, expected true, before 0.',
      ].join('\n')
    );
    assert.deepStrictEqual(mixed.repair_comparison, {
      regressed: [1],
      fixed: [2],
      still_passing: [3],
      unchanged_failures: [4],
      changed_failures: [5],
    });
    assert.match(mixed.action, /return type/);
    assert.match((await review('(1) returned -4, expected -2, before -5.')).action, /toward/);
    assert.match((await review('(1) returned -5, expected -2, before -4.')).action, /away/);
    const row = '(1) returned 1, expected 2, before 1.';
    for (const prefix of [
      row,
      '(1) returned 1, expected 3, before 1.',
      '(2) returned 1, expected 3.',
      '(true) returned 1, expected 3, before 1.',
      '(2,3) returned 1, expected 3, before 1.',
      '(2) returned 1, expected 3, before invalid.',
      Array.from(
        { length: 32 },
        (_, i) => '(' + (i + 2) + ') returned 1, expected 3, before 1.'
      ).join('\n'),
    ]) {
      assert.strictEqual((await review(prefix + '\n' + row)).repair_comparison, undefined);
    }
    const resolved = await review(row + '\nRetry\n(1) returned 2, expected 2, before 1.');
    assert.ok(!resolved.signals.includes('test_mismatch'));
    assert.strictEqual(resolved.repair_comparison, undefined);
    for (const invalid of [
      '(1) returned 1, expected 2, before 1. extra',
      '(1) returned 1, expected 2, before privateRate.',
      '(1) returned 1, expected 2, before 1e999.',
      '(1) returned 1, expected 2, before 9007199254740992.',
      '(1) returned 1, expected 2, before -0.',
      '(1) returned 1, expected 2, before 1, before 2.',
      '(1) returned 1, expected 2, before 1.\nResolved',
      '(privateRate) returned 1, expected 2, before 1.',
    ]) {
      assert.ok(!(await review(invalid)).signals.includes('test_mismatch'));
    }
  } finally {
    await orchestrator.dispose();
  }
}

async function testMismatchContext(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();
  let step = 0;
  async function advise(thought: string): Promise<string> {
    const result = await orchestrator.processThought(
      createMockThought({ thought, thought_number: ++step, total_thoughts: 25, repair_hints: true })
    );
    const primary = result.actionRanking.primary;
    assert.strictEqual(primary.signals[0], 'test_mismatch');
    assert.strictEqual(result.recommendations[0], primary.action);
    assert.doesNotMatch(primary.action, /privateRate|78213|98765|hidden/);
    return primary.action;
  }

  try {
    const pair = await advise(
      'privateRate(78213, true) expected true, got true\r\n' +
        'privateRate(78213, false) expected false, got true'
    );
    assert.match(pair, /failing check 2 of 2.*passing check 1.*argument 2.*unchanged/i);
    assert.match(pair, /both branches/);
    assert.match(
      await advise('(8,8) expected false, got true\n(8,7) expected true, got true'),
      /argument 2.*equality with argument 1/
    );
    assert.match(
      await advise('(3) expected true, got false\n(5) expected false, got false'),
      /integer between/
    );
    assert.match(
      await advise('(6,-2) expected 4, got 3\n(6,2) expected 2, got 2'),
      /argument 2.*opposite signs/
    );
    assert.match(
      await advise('(1) expected 4, got 3\n(1) expected 4, got 4'),
      /same inputs.*shared state/
    );
    const two = await advise('(0,1,1) expected false, got true\n(1,1,2) expected true, got true');
    assert.match(two, /arguments 1 and 3.*one at a time/i);
    const swapped = await advise('(2,9) expected 4, got 5\n(9,2) expected 4, got 4');
    assert.match(swapped, /swap.*arguments 1 and 2.*same result/i);
    const conflict = await advise('(1,2) expected 3, got 2\n(1,2) expected 2, got 2');
    assert.match(conflict, /same inputs.*different expected/i);
    const error = await advise(
      '(false,0) expected false, got TypeError\n(true,0) expected true, got true'
    );
    assert.match(error, /check 1 of 2.*TypeError.*argument 1/i);
    assert.match(await advise('expected 0\nReceived: RangeError'), /RangeError/);
    assert.match(await advise('expected 1, got ReferenceError'), /initialization order/);
    const fractional = await advise('(-98765) expected 7, got 7.25');
    assert.match(fractional, /fractional.*round.*negative/i);
    const overflow = await advise('(-1e308,1e308) expected 1, got Infinity');
    assert.match(overflow, /subtract.*arguments 1 and 2.*overflow/i);
    assert.doesNotMatch(await advise('(1,0) expected 1, got Infinity'), /overflow/i);

    for (const thought of [
      'first(0) expected false, got true\nsecond(1) expected true, got true',
      '(hidden,0) expected false, got true\n(hidden,1) expected true, got true',
      '(0,1) expected false, got true\n(1) expected true, got true',
      '(0) expected false, got true\n(true) expected true, got true',
      '(9007199254740993) expected false, got true\n(9007199254740992) expected true, got true',
      '(0,1,2) expected false, got true\n(1,2,3) expected true, got true',
      '(0,1,2,3,4,5,6,7,8) expected false, got true\n(1,1,2,3,4,5,6,7,8) expected true, got true',
      '(0) expected false, got true\n' + '(1) expected true, got true\n'.repeat(32),
    ]) {
      assert.doesNotMatch(await advise(thought), /passing check|argument|same inputs/i);
    }
  } finally {
    await orchestrator.dispose();
  }
}

async function testPassingChecksSuggestBoundaries(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();
  let step = 0;
  const review = (thought: string, more = true) =>
    orchestrator.processThought(
      createMockThought({
        thought,
        thought_number: ++step,
        total_thoughts: 15,
        next_thought_needed: more,
      })
    );
  const batch = '(7913, 2) expected true, got true\r\n(0, 4) expected false, got false';
  try {
    const result = await review('expected 2, got 3\nAfter fix\n' + batch);
    assert.ok(result.actionRanking.primary.signals.includes('test_coverage'));
    assert.strictEqual(result.recommendations[0], result.actionRanking.primary.action);
    assert.match(result.recommendations[0], /zero.*argument 2/i);
    assert.match(result.recommendations[0], /equal/i);
    assert.doesNotMatch(result.recommendations[0], /7913|argument 1\b/);
    const signed = await review('(-1,2) expected 1, got 1\n(2,2) expected 0, got 0');
    assert.match(signed.recommendations[0], /negative/i);
    assert.doesNotMatch(signed.recommendations[0], /equal/i);
    const mismatch = await review('(1,2) expected true, got false\n' + batch);
    assert.ok(mismatch.actionRanking.primary.signals.includes('test_mismatch'));
    for (const thought of [
      '(2) expected 1, got 1',
      batch + '\n(1) expected 1, got 1',
      batch + '\n(1,2) expected NaN, got NaN',
      batch + '\n(1,redacted) expected true, got true',
      batch + '\n(1,9007199254740992) expected 0, got 0',
      batch + '\nResolved',
    ]) {
      assert.ok(!(await review(thought)).actionRanking.primary.signals.includes('test_coverage'));
    }
    assert.ok(
      !(await review(batch, false)).actionRanking.primary.signals.includes('test_coverage')
    );
  } finally {
    await orchestrator.dispose();
  }
}

async function testReasoningModeShiftsToValidation(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
  });

  const result = await orchestrator.processThought(
    createMockThought({
      thought:
        'We should verify whether stale cache invalidation is the root cause by reproducing the failure after clearing cache.',
    })
  );

  assert.strictEqual(
    result.cognitiveState.reasoning_mode,
    'validation',
    'Evidence-oriented reasoning should enter validation mode'
  );
  assert.ok(
    result.cognitiveState.recent_mode_shifts.some(
      shift => shift.to === 'validation' && shift.thought_number === 1
    ),
    'Validation mode should record a bounded shift entry'
  );
  assert.doesNotMatch(result.recommendations.join(' '), /reasoning mode/i);

  await orchestrator.dispose();
  console.log('  ✓ Reasoning mode shifts to validation');
}

async function testReasoningModeTracksRevision(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
  });

  await orchestrator.processThought(
    createMockThought({
      thought: 'We should verify the cache invalidation path with a reproducible test.',
    })
  );

  const result = await orchestrator.processThought(
    createMockThought({
      thought:
        'Revision: the earlier cache theory is weaker because the failure persists after cache clear.',
      thought_number: 2,
      is_revision: true,
      revises_thought: 1,
    })
  );

  assert.strictEqual(
    result.cognitiveState.reasoning_mode,
    'revision',
    'Explicit revisions should switch the reasoning mode to revision'
  );
  assert.ok(
    result.cognitiveState.recent_mode_shifts.some(
      shift => shift.from === 'validation' && shift.to === 'revision' && shift.thought_number === 2
    ),
    'Revision mode should capture the transition from the prior mode'
  );

  await orchestrator.dispose();
  console.log('  ✓ Reasoning mode tracks revision');
}

async function testReasoningModeConvergesAtSequenceEnd(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
  });

  const result = await orchestrator.processThought(
    createMockThought({
      thought: 'The logs confirm the migration timeout, so we can stop exploring and act on that.',
      total_thoughts: 1,
      next_thought_needed: false,
    })
  );

  assert.strictEqual(
    result.cognitiveState.reasoning_mode,
    'convergence',
    'Completed reasoning should switch into convergence mode'
  );
  assert.ok(
    result.cognitiveState.recent_mode_shifts.some(
      shift => shift.to === 'convergence' && shift.thought_number === 1
    ),
    'Convergence mode should record the transition'
  );
  assert.doesNotMatch(result.recommendations.join(' '), /reasoning mode/i);
  assert.deepStrictEqual(result.recommendations, ['No recommendation.']);

  await orchestrator.dispose();
  console.log('  ✓ Reasoning mode converges at sequence end');
}

async function testAbstentionAndCurrentEvidence(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();
  try {
    const review = (thought: string, thought_number: number, more = true) =>
      orchestrator.processThought(
        createMockThought({ thought, thought_number, next_thought_needed: more })
      );
    const claim = await review('Hypothesis: private_label delays startup.', 1);
    assert.doesNotMatch(JSON.stringify(claim.actionRanking), /private_label/);
    const alternatives = await review(
      'Hypothesis: the disk delays startup. Hypothesis: the queue delays startup.',
      2
    );
    assert.match(alternatives.recommendations[0], /different predictions|predict different/i);
    const ledger = alternatives.cognitiveState.hypothesis_ledger;
    for (const [index, thought] of [
      'What should I do next?',
      'This is urgent and needs immediate attention.',
      'Expected: 42\nReceived: 40\nAll tests passed',
      'I am unsure because I need more information.',
      'What is the likely root cause? I have no observations.',
      'The root cause is unknown.',
      'Done.',
    ].entries()) {
      const result = await review(thought, index + 3, thought !== 'Done.');
      assert.deepStrictEqual(result.recommendations, ['No recommendation.']);
      assert.deepStrictEqual(result.actionRanking.primary.signals, []);
      assert.deepStrictEqual(result.cognitiveState.hypothesis_ledger, ledger);
    }
  } finally {
    await orchestrator.dispose();
  }
}

async function testRelatedClaimsAreNotRepeats(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();
  try {
    const review = (thought: string, thought_number: number) =>
      orchestrator.processThought(createMockThought({ thought, thought_number }));
    await review('Hypothesis: stale cache entries cause retry failures.', 1);
    const queue = 'Hypothesis: stale queue entries cause retry failures.';
    const alternative = await review(queue, 2);
    assert.deepStrictEqual(alternative.actionRanking.primary.signals, ['competing_hypotheses']);
    assert.match(alternative.recommendations[0], /steps 1 and 2.*predict different/i);
    assert.doesNotMatch(alternative.recommendations.join(' '), /highly similar/);
    const repeated = await review(queue, 3);
    assert.deepStrictEqual(repeated.actionRanking.primary.signals, ['repeated_reasoning']);
    const explicit = await review('Hypothesis: unknown fields cause validation failures.', 4);
    assert.match(explicit.recommendations[0], /step 4/);
  } finally {
    await orchestrator.dispose();
  }
}

async function testRepeatedReasoningDetectionHandlesParaphrases(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator({
    intervention_cooldown_ms: 0,
  });

  await orchestrator.processThought(
    createMockThought({
      thought: 'We should evaluate peak API latency before changing the architecture',
    })
  );

  const result = await orchestrator.processThought(
    createMockThought({
      thought: 'Before we change the architecture, we need to assess peak API latency',
      thought_number: 2,
      total_thoughts: 3,
    })
  );

  assert.deepStrictEqual(result.recommendations, [result.actionRanking.primary.action]);
  assert.match(result.recommendations[0], /highly similar to a recent step \(#1\)/);

  await orchestrator.dispose();
  console.log('  ✓ Repeated reasoning detection handles paraphrases');
}

async function testRepeatDetectionRespectsNewDetails(): Promise<void> {
  const cases = [
    ['Run the import with 2 workers', 'Run the import with 8 workers'],
    ['The queue is draining normally', 'The queue is not draining normally'],
    ['Try the export with compression', 'Try the export without compression'],
    ['Measure the render time', 'Measure the render time under heavy load'],
  ];
  for (const [first, changed] of cases) {
    const orchestrator = await createTestCognitiveOrchestrator();
    try {
      await orchestrator.processThought(createMockThought({ thought: first }));
      for (const thought_number of [2, 3]) {
        const result = await orchestrator.processThought(
          createMockThought({ thought: changed, thought_number })
        );
        const warned = result.recommendations.some(line =>
          line.includes('highly similar to a recent step')
        );
        assert.strictEqual(warned, thought_number === 3, 'Only the unchanged retry should warn');
      }
    } finally {
      await orchestrator.dispose();
    }
  }
}

// ============================================================================
// Plugin Add/Remove Tests
// ============================================================================

async function testAddPlugin(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();

  const mockPlugin = {
    id: 'test-mock-plugin',
    name: 'Test Mock Plugin',
    version: '1.0.0',
    description: 'A mock plugin for testing',
    priority: 5,
    enabled: true,
    shouldActivate: () => true,
    process: async () => [],
    getMetrics: () => ({
      activation_count: 0,
      success_rate: 0,
      average_impact_score: 0,
      user_satisfaction: 0,
      average_response_time: 0,
      cognitive_efficiency: 0,
      performance_by_domain: {},
      performance_by_complexity: {},
      improvement_rate: 0,
      adaptation_speed: 0,
      synergy_with_plugins: {},
      conflict_rate: 0,
    }),
    handleFeedback: async () => {},
    on: () => {},
    removeAllListeners: () => {},
  };

  // Should not throw
  orchestrator.addPlugin(mockPlugin as any);

  await orchestrator.dispose();
  console.log('  ✓ Add plugin works');
}

async function testRemovePlugin(): Promise<void> {
  const orchestrator = await createTestCognitiveOrchestrator();

  // Try to remove a non-existent plugin
  const result = orchestrator.removePlugin('non-existent-plugin');
  assert.strictEqual(result, false, 'Should return false for non-existent plugin');

  await orchestrator.dispose();
  console.log('  ✓ Remove plugin works');
}

// ============================================================================
// Test Runner
// ============================================================================

const tests = [
  // Creation
  { name: 'Orchestrator creation', fn: testOrchestratorCreation },
  { name: 'Orchestrator with custom config', fn: testOrchestratorWithCustomConfig },

  // Thought Processing
  { name: 'Process thought returns result', fn: testProcessThoughtReturnsResult },
  {
    name: 'Interventions expose activation context',
    fn: testInterventionsExposeActivationContext,
  },
  { name: 'Process thought updates cognitive state', fn: testProcessThoughtUpdatesCognitiveState },
  { name: 'Process thought generates session id', fn: testProcessThoughtGeneratesSessionId },
  { name: 'Process multiple thoughts', fn: testProcessMultipleThoughts },
  { name: 'Process thought with session context', fn: testProcessThoughtWithSessionContext },
  {
    name: 'Process thought builds hypothesis ledger',
    fn: testProcessThoughtBuildsHypothesisLedger,
  },
  {
    name: 'Reported evidence stays separate from the claim',
    fn: testReportedEvidenceStaysSeparateFromClaim,
  },
  {
    name: 'Evidence retention, priority and invalidation',
    fn: testEvidenceLifecycle,
  },
  {
    name: 'Revision thought updates hypothesis ledger',
    fn: testRevisionThoughtUpdatesHypothesisLedger,
  },
  {
    name: 'Recommendations prioritize top hypothesis',
    fn: testRecommendationsPrioritizeTopHypothesis,
  },
  {
    name: 'Action ranking prioritizes top hypothesis validation',
    fn: testActionRankingPrioritizesTopHypothesisValidation,
  },
  {
    name: 'Persona metadata alone does not justify a recommendation',
    fn: testPersonaMetadataIsNotEvidence,
  },
  { name: 'Process revision thought', fn: testProcessRevisionThought },
  { name: 'Process branching thought', fn: testProcessBranchingThought },

  // Cognitive State
  { name: 'Get cognitive state structure', fn: testGetCognitiveState },
  { name: 'Cognitive state immutability', fn: testCognitiveStateImmutability },

  // Intervention Cooldown
  { name: 'Intervention cooldown', fn: testInterventionCooldown },
  { name: 'Session and feedback attribution over stdio', fn: testSessionAttribution },

  // Plugin Performance
  { name: 'Get plugin performance', fn: testGetPluginPerformance },

  // Insight History
  { name: 'Get insight history', fn: testGetInsightHistory },

  // Events
  { name: 'Thought processed event', fn: testThoughtProcessedEvent },
  { name: 'Config updated event', fn: testConfigUpdatedEvent },

  // Configuration
  { name: 'Update config', fn: testUpdateConfig },

  // Reset
  { name: 'Reset cognitive state', fn: testReset },

  // Feedback
  { name: 'Provide feedback', fn: testProvideFeedback },
  { name: 'Record reasoning outcome', fn: testRecordReasoningOutcome },

  // Error Handling
  { name: 'Handle edge case input', fn: testProcessThoughtWithInvalidData },

  // Disposal
  { name: 'Disposal', fn: testDisposal },
  { name: 'Destroy alias', fn: testDestroyAlias },

  // State Service Integration
  { name: 'Get unified state', fn: testGetUnifiedState },
  { name: 'Get system health', fn: testGetSystemHealth },
  { name: 'Get state stats', fn: testGetStateStats },

  // Detection
  { name: 'Complexity detection', fn: testComplexityDetection },
  { name: 'Urgency handling', fn: testUrgencyRecommendations },
  { name: 'Phase 5 inactive on routine thoughts', fn: testPhase5StaysInactiveForRoutineThoughts },
  {
    name: 'Demanding thoughts do not trigger simulated analysis',
    fn: testDemandingThoughtDoesNotSimulateAnalysis,
  },
  {
    name: 'Revision compares the referenced steps',
    fn: testRevisionComparesReferencedSteps,
  },
  {
    name: 'Advice prioritizes the latest failing test results',
    fn: testAdviceUsesLatestTestResults,
  },
  {
    name: 'Failure summaries bound check lists and require complete baselines for regressions',
    fn: testFailureSummary,
  },
  {
    name: 'Repair feedback distinguishes regressions from persistent failures',
    fn: testRepairFeedback,
  },
  {
    name: 'Mismatch advice uses comparable checks and keeps inputs private',
    fn: testMismatchContext,
  },
  {
    name: 'Passing integer examples suggest uncovered boundaries',
    fn: testPassingChecksSuggestBoundaries,
  },
  {
    name: 'Reasoning mode shifts to validation',
    fn: testReasoningModeShiftsToValidation,
  },
  {
    name: 'Reasoning mode tracks revision',
    fn: testReasoningModeTracksRevision,
  },
  {
    name: 'Reasoning mode converges at sequence end',
    fn: testReasoningModeConvergesAtSequenceEnd,
  },
  {
    name: 'Abstain on unrelated steps even with earlier claims',
    fn: testAbstentionAndCurrentEvidence,
  },
  {
    name: 'Distinguish related claims across steps from repeats',
    fn: testRelatedClaimsAreNotRepeats,
  },
  {
    name: 'Repeated reasoning detection handles paraphrases',
    fn: testRepeatedReasoningDetectionHandlesParaphrases,
  },
  {
    name: 'Repeat detection respects new details',
    fn: testRepeatDetectionRespectsNewDetails,
  },

  // Plugin Management
  { name: 'Add plugin', fn: testAddPlugin },
  { name: 'Remove plugin', fn: testRemovePlugin },
];

export async function runCognitiveOrchestratorTests(): Promise<{ passed: number; failed: number }> {
  console.log('\n🧠 Running CognitiveOrchestrator Tests\n');

  let passed = 0;
  let failed = 0;

  for (const test of tests) {
    try {
      await test.fn();
      passed++;
    } catch (error) {
      console.log(`  ✗ ${test.name}`);
      console.log(`    Error: ${error instanceof Error ? error.message : String(error)}`);
      if (error instanceof Error && error.stack) {
        console.log(`    Stack: ${error.stack.split('\n')[1]?.trim()}`);
      }
      failed++;
    }
  }

  console.log(`\n📊 CognitiveOrchestrator Results: ${passed} passed, ${failed} failed\n`);

  return { passed, failed };
}

// Run if executed directly
if (process.argv[1]?.includes('cognitive-orchestrator.test')) {
  runCognitiveOrchestratorTests()
    .then(({ passed, failed }) => {
      process.exit(failed > 0 ? 1 : 0);
    })
    .catch(error => {
      console.error('Test runner failed:', error);
      process.exit(1);
    });
}
