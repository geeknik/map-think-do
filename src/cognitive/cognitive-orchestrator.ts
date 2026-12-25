/**
 * @fileoverview Cognitive Orchestrator
 *
 * This orchestrator integrates cognitive plugins and manages structured
 * reasoning behavior across the system.
 *
 * Key responsibilities:
 * - Cognitive plugin management and coordination
 * - Context analysis and cognitive state management
 * - Adaptive learning and self-improvement
 * - Memory integration and pattern recognition
 * - Emergent behavior facilitation
 */

import { EventEmitter } from 'events';
import { randomUUID } from 'node:crypto';
import { ErrorSeverity, handleError } from '../utils/error-handler.js';
import { SecureLogger } from '../utils/secure-logger.js';
import { CognitiveCircularBuffer, BufferFactory } from '../utils/circular-buffer.js';
import { ErrorBoundary, ErrorBoundaryFactory } from '../utils/error-boundary.js';
import {
  CognitivePluginManager,
  CognitiveContext,
  PluginIntervention,
  CognitivePlugin,
  PluginMetrics,
} from './plugin-system.js';
import { PersonaPlugin } from './plugins/persona-plugin.js';
import { MemoryStore, StoredThought, ReasoningSession } from '../memory/memory-store.js';
import { ValidatedThoughtData } from '../server.js';
import {
  StateTracker,
  CognitiveState,
  HypothesisEvidence,
  HypothesisLedgerEntry,
  ReasoningMode,
  ReasoningModeShift,
} from './state-tracker.js';
import { InsightDetector, CognitiveInsight } from './insight-detector.js';
import { LearningManager } from './learning-manager.js';
import { DependencyContainer, ServiceTokens, Disposable } from './dependency-container.js';
import { StateService } from '../state/state-service.js';
import {
  compareRepair,
  mismatchHint,
  parseTestCheck,
  planTestProbes,
  repairHint,
  type RepairComparison,
  type TestCheck,
  type TestProbe,
} from './test-result-hints.js';

export class InvalidEvidenceError extends Error {}

/**
 * Orchestrator configuration
 */
export interface OrchestratorConfig {
  // Plugin management
  max_concurrent_interventions: number;
  intervention_cooldown_ms: number;
  adaptive_plugin_selection: boolean;

  // Learning settings
  learning_rate: number;
  memory_integration_enabled: boolean;
  pattern_recognition_threshold: number;
  adaptive_learning_enabled: boolean;

  // Emergence settings
  emergence_detection_enabled: boolean;
  breakthrough_detection_sensitivity: number;
  insight_cultivation_enabled: boolean;

  // Performance settings
  performance_monitoring_enabled: boolean;
  self_optimization_enabled: boolean;
  cognitive_load_balancing: boolean;
}

export interface RankedAction {
  action: string;
  rationale: string;
  signals: string[];
  test_probes?: TestProbe[];
  test_failures?: { first: number; count: number; total: number; checks?: number[] };
  repair_comparison?: RepairComparison;
  prediction_check?: { row: number; candidates: number; max_remaining: number };
}

// Each letter groups candidates predicting the same outcome for just this row.
// Minimize the worst case without assuming any candidate is correct. Keep the
// first tie so the caller can put cheaper checks first.
export function selectPredictionCheck(
  rows: string[]
): NonNullable<RankedAction['prediction_check']> | null {
  let best = null;
  for (const [index, row] of rows.entries()) {
    const counts = new Map<string, number>();
    for (const label of row) counts.set(label, (counts.get(label) ?? 0) + 1);
    const largest = Math.max(...counts.values());
    if (largest < row.length && (!best || largest < best.max_remaining)) {
      best = { row: index + 1, candidates: row.length, max_remaining: largest };
    }
  }
  return best;
}

export interface ActionRanking {
  status: 'recommended' | 'abstained';
  primary: RankedAction;
  fallback?: RankedAction;
  do_not_do_yet?: RankedAction;
}

interface ThoughtResult {
  interventions: PluginIntervention[];
  insights: CognitiveInsight[];
  cognitiveState: CognitiveState;
  recommendations: string[];
  actionRanking: ActionRanking;
  thoughtPersisted: boolean;
}

const GENERIC_REDUCED_FUNCTIONALITY_RECOMMENDATION =
  'Cognitive processing completed with reduced functionality due to an internal error.';

/**
 * Main Cognitive Orchestrator with Dependency Injection
 */
export class CognitiveOrchestrator extends EventEmitter implements Disposable {
  private container: DependencyContainer;
  private pluginManager!: CognitivePluginManager;
  private memoryStore?: MemoryStore;
  private cognitiveState!: CognitiveState;
  private stateTracker!: StateTracker;
  private insightDetector!: InsightDetector;
  private learningManager!: LearningManager;
  private logger!: SecureLogger;
  private config!: OrchestratorConfig;
  private stateService!: StateService;

  // Plugin instances - injected
  private personaPlugin!: PersonaPlugin;

  // State tracking with memory bounds
  private sessionHistory: Map<string, ReasoningSession> = new Map();
  private interventionHistory!: CognitiveCircularBuffer<PluginIntervention>;
  private insightHistory!: CognitiveCircularBuffer<CognitiveInsight>;
  private lastInterventionTime: number = 0;
  private thoughtOutputHistory!: CognitiveCircularBuffer<string>;

  // Error boundaries for resilient operation
  private pluginBoundary!: ErrorBoundary;
  private memoryBoundary!: ErrorBoundary;
  private generalBoundary!: ErrorBoundary;

  // Memory management limits
  private readonly MAX_SESSION_HISTORY = 100;

  constructor(container: DependencyContainer) {
    super();
    this.container = container;
  }

  /**
   * Initialize the orchestrator with dependency injection
   * This replaces the constructor logic to support async initialization
   */
  async initialize(): Promise<void> {
    // Resolve all dependencies from container
    this.config = await this.container.resolve<OrchestratorConfig>(
      ServiceTokens.ORCHESTRATOR_CONFIG
    );
    this.logger = await this.container.resolve<SecureLogger>(ServiceTokens.LOGGER);
    this.memoryStore = await this.container.resolve<MemoryStore>(ServiceTokens.MEMORY_STORE);
    this.stateService = await this.container.resolve<StateService>(ServiceTokens.STATE_SERVICE);

    // Initialize state management
    this.stateTracker = await this.container.resolve<StateTracker>(ServiceTokens.STATE_TRACKER);
    this.cognitiveState = this.stateTracker.getState();
    this.learningManager = await this.container.resolve<LearningManager>(
      ServiceTokens.LEARNING_MANAGER
    );
    this.insightDetector = await this.container.resolve<InsightDetector>(
      ServiceTokens.INSIGHT_DETECTOR
    );

    // Initialize plugin system
    this.pluginManager = await this.container.resolve<CognitivePluginManager>(
      ServiceTokens.PLUGIN_MANAGER
    );
    this.personaPlugin = await this.container.resolve<PersonaPlugin>(ServiceTokens.PERSONA_PLUGIN);

    // Initialize utilities
    const bufferFactory = await this.container.resolve<typeof BufferFactory>(
      ServiceTokens.BUFFER_FACTORY
    );
    const errorBoundaryFactory = await this.container.resolve<typeof ErrorBoundaryFactory>(
      ServiceTokens.ERROR_BOUNDARY_FACTORY
    );

    // Initialize memory-bounded circular buffers
    this.interventionHistory = bufferFactory.createInterventionBuffer(1000);
    this.insightHistory = bufferFactory.createInsightBuffer(500);
    this.thoughtOutputHistory = bufferFactory.createThoughtBuffer(2000);

    // Initialize error boundaries for resilient operation
    this.pluginBoundary = errorBoundaryFactory.createPluginBoundary();
    this.memoryBoundary = errorBoundaryFactory.createMemoryBoundary();
    this.generalBoundary = errorBoundaryFactory.createExternalBoundary();

    // Set up event listeners
    this.setupEventListeners();

    // Complete state service initialization with orchestrator
    await this.finalizeStateServiceInitialization();

    console.error('Cognitive Orchestrator initialized with dependency injection');
  }

  /**
   * Complete state service initialization with orchestrator dependencies
   */
  private async finalizeStateServiceInitialization(): Promise<void> {
    try {
      // Initialize state service with orchestrator dependencies
      await this.stateService.initialize({
        orchestrator: this,
        memoryStore: this.memoryStore,
      });

      // Set up state synchronization
      this.setupStateSync();
    } catch (error) {
      console.error('❌ Failed to finalize state service initialization:', error);
    }
  }

  /**
   * Set up bidirectional state synchronization
   */
  private setupStateSync(): void {
    // Subscribe to cognitive state changes for performance monitoring
    this.on('thought_processed', event => {
      // Record request performance
      this.stateService.recordRequest(event.processing_time, true);

      const currentSession = this.stateService.getState().session;

      // Update cognitive state in unified state
      this.stateService.updateState(
        {
          cognitive: event.cognitiveState,
          session: {
            ...currentSession,
            currentSessionId: event.cognitiveState.session_id,
          },
        },
        'cognitive_orchestrator'
      );
    });

    // Subscribe to orchestration errors for performance tracking
    this.on('orchestration_error', () => {
      this.stateService.recordRequest(0, false);
    });
  }

  /**
   * Process a thought with full cognitive orchestration
   */
  async processThought(
    thoughtData: ValidatedThoughtData,
    sessionContext?: Partial<ReasoningSession>
  ): Promise<ThoughtResult> {
    // Reject invalid links before the tracker, plugins or storage see this step.
    if (thoughtData.evidence) this.validateEvidence(thoughtData.evidence, thoughtData.thought);
    return this.generalBoundary.execute(
      async () => this.processThoughtInternal(thoughtData, sessionContext),
      {
        component: 'CognitiveOrchestrator',
        method: 'processThought',
        input: { thoughtData, sessionContext },
      },
      async () => {
        // Fallback: return minimal safe response
        console.error('🚨 Cognitive processing failed, returning fallback response');
        return {
          thoughtPersisted: false,
          interventions: [],
          insights: [],
          cognitiveState: this.snapshotCognitiveState(),
          recommendations: [GENERIC_REDUCED_FUNCTIONALITY_RECOMMENDATION],
          actionRanking: this.abstain(GENERIC_REDUCED_FUNCTIONALITY_RECOMMENDATION),
        };
      }
    );
  }

  private async processThoughtInternal(
    thoughtData: ValidatedThoughtData,
    sessionContext?: Partial<ReasoningSession>
  ): Promise<ThoughtResult> {
    const startTime = Date.now();

    try {
      // Update cognitive state with error boundary
      await this.generalBoundary.execute(
        () => this.updateCognitiveState(thoughtData, sessionContext),
        { component: 'CognitiveOrchestrator', method: 'updateCognitiveState' }
      );

      // Build cognitive context with error boundary
      const context = await this.generalBoundary.execute(
        () => this.buildCognitiveContext(thoughtData, sessionContext),
        { component: 'CognitiveOrchestrator', method: 'buildCognitiveContext' }
      );

      // Rate-limit plugins only. Every step still needs ranking and persistence.
      const coolingDown =
        Date.now() - this.lastInterventionTime < this.config.intervention_cooldown_ms;
      const interventions = coolingDown
        ? []
        : await this.pluginBoundary.execute(
            () => this.orchestrateInterventions(context),
            { component: 'CognitiveOrchestrator', method: 'orchestrateInterventions' },
            async () => {
              console.error('🔌 Plugin orchestration failed, using fallback');
              return []; // Return empty interventions as fallback
            }
          );

      // Detect insights and emergent patterns with error boundary
      const insights = await this.generalBoundary.execute(
        () => this.detectInsights(context, interventions),
        { component: 'CognitiveOrchestrator', method: 'detectInsights' },
        async () => {
          console.error('🔍 Insight detection failed, using fallback');
          return []; // Return empty insights as fallback
        }
      );

      const previousClaims = this.cognitiveState.hypothesis_ledger;
      const currentClaims = this.updateHypothesisLedger(thoughtData);
      const match = this.findRepeatedReasoningSignal(context, thoughtData.thought);
      // Similar wording with a distinct claim calls for comparison. Never
      // attach evidence or choose between multiple earlier claims by overlap.
      const introduced = currentClaims.some(
        claim => !previousClaims.some(old => old.id === claim.id)
      );
      const repeat = introduced ? null : match;
      const compareWith =
        introduced &&
        match &&
        currentClaims.length === 1 &&
        match.step !== thoughtData.thought_number &&
        previousClaims.filter(old => old.created_at_thought === match.step).length === 1
          ? match.step
          : undefined;
      this.updateReasoningMode(thoughtData, context, insights, currentClaims[0], repeat !== null);
      const actionRanking = this.buildActionRanking(
        thoughtData,
        currentClaims,
        repeat,
        compareWith
      );
      const recommendations = [actionRanking.primary.action];
      if (
        repeat &&
        actionRanking.primary.signals.includes('repeated_reasoning') &&
        actionRanking.primary.action !== this.repeatWarning(repeat.step)
      ) {
        recommendations.push(this.repeatWarning(repeat.step));
      }

      // Record output for reflection (secure logging)
      const thoughtContent = interventions.map(i => i.content).join('\n');
      this.thoughtOutputHistory.push(thoughtContent);

      // Log cognitive output securely
      await this.logger.logThought(thoughtContent, 'CognitiveOrchestrator', 'processThought', {
        session_id: this.cognitiveState.session_id,
        thought_count: this.cognitiveState.thought_count,
        intervention_count: interventions.length,
        insight_count: insights.length,
      });

      // Enforce memory limits periodically
      if (this.cognitiveState.thought_count % 10 === 0) {
        this.enforceMemoryLimits();
      }

      const thoughtPersisted = await this.memoryBoundary.execute(
        () => this.updateMemory(thoughtData, context, interventions, insights),
        { component: 'CognitiveOrchestrator', method: 'updateMemory' },
        async () => false
      );

      // Learn and adapt with error boundary
      await this.generalBoundary.execute(
        () => this.learnAndAdapt(context, interventions, insights),
        { component: 'CognitiveOrchestrator', method: 'learnAndAdapt' },
        async () => {
          console.error('🧠 Learning adaptation failed, continuing without learning updates');
          // Continue without learning updates
        }
      );

      // Update intervention time
      if (interventions.length > 0) {
        this.lastInterventionTime = Date.now();
      }

      const processingTime = Date.now() - startTime;

      // Emit orchestration event
      this.emit('thought_processed', {
        thought: thoughtData,
        interventions,
        insights,
        cognitiveState: this.snapshotCognitiveState(),
        processing_time: processingTime,
      });

      return {
        interventions,
        insights,
        cognitiveState: this.snapshotCognitiveState(),
        recommendations,
        actionRanking,
        thoughtPersisted,
      };
    } catch (error) {
      handleError('CognitiveOrchestrator', 'processThought', error, ErrorSeverity.ERROR, {
        thoughtNumber: thoughtData.thought_number,
        sessionId: this.cognitiveState.session_id,
      });

      this.emit('orchestration_error', { error, thought: thoughtData });

      // For critical components, we should propagate the error
      if (this.cognitiveState.thought_count < 1) {
        // First thought failure is critical
        throw error;
      }

      return {
        thoughtPersisted: false,
        interventions: [],
        insights: [],
        cognitiveState: this.snapshotCognitiveState(),
        recommendations: [GENERIC_REDUCED_FUNCTIONALITY_RECOMMENDATION],
        actionRanking: this.abstain(GENERIC_REDUCED_FUNCTIONALITY_RECOMMENDATION),
      };
    }
  }

  /**
   * Provide feedback on intervention effectiveness
   */
  async provideFeedback(
    interventions: PluginIntervention[],
    outcome: 'success' | 'failure' | 'partial',
    impact_score: number,
    context: CognitiveContext
  ): Promise<void> {
    try {
      // Provide feedback to plugin manager
      await this.pluginManager.provideFeedback(interventions, outcome, impact_score, context);

      // Update cognitive state based on feedback
      this.stateTracker.updateFromFeedback(outcome, impact_score);

      // Learn from feedback
      await this.learnFromFeedback(interventions, outcome, impact_score, context);
    } catch (error) {
      handleError('CognitiveOrchestrator', 'provideFeedback', error, ErrorSeverity.WARNING, {
        outcome,
        impactScore: impact_score,
        sessionId: this.cognitiveState.session_id,
      });
      // Feedback errors shouldn't break the flow but should be monitored
    }
  }

  /**
   * Apply an outcome feedback signal to the live cognitive state. Durable
   * outcome persistence (confidence calibration, learning patterns) is handled
   * by the server against its SQLiteStore — this method only updates the
   * orchestrator's in-process cognitive state. Best-effort: never throws.
   */
  recordReasoningOutcome(params: {
    sessionId: string;
    outcome: 'success' | 'failure' | 'partial';
    outcomeScore: number;
  }): void {
    const { sessionId, outcome, outcomeScore } = params;
    try {
      this.stateTracker.updateFromFeedback(outcome, outcomeScore);
      this.emit('reasoning_outcome_recorded', { sessionId, outcome, outcomeScore });
    } catch (error) {
      handleError('CognitiveOrchestrator', 'recordReasoningOutcome', error, ErrorSeverity.WARNING, {
        sessionId,
        outcome,
      });
    }
  }

  /**
   * Get current cognitive state
   */
  getCognitiveState(): CognitiveState {
    return this.snapshotCognitiveState();
  }

  /**
   * Get unified system state
   */
  getUnifiedState() {
    return this.stateService.getState();
  }

  /**
   * Get system health overview
   */
  getSystemHealth() {
    return this.stateService.getSystemHealth();
  }

  /**
   * Get state statistics
   */
  getStateStats() {
    return this.stateService.getStateStats();
  }

  /**
   * Get plugin performance summary
   */
  getPluginPerformance(): Record<string, PluginMetrics> {
    return this.pluginManager.getPerformanceSummary();
  }

  /**
   * Add a custom cognitive plugin
   */
  addPlugin(plugin: CognitivePlugin): void {
    this.pluginManager.registerPlugin(plugin);
  }

  /**
   * Remove a cognitive plugin
   */
  removePlugin(pluginId: string): boolean {
    return this.pluginManager.unregisterPlugin(pluginId);
  }

  /**
   * Update orchestrator configuration
   */
  updateConfig(newConfig: Partial<OrchestratorConfig>): void {
    this.config = { ...this.config, ...newConfig };
    this.emit('config_updated', this.config);
  }

  /**
   * Get insight history
   */
  getInsightHistory(): CognitiveInsight[] {
    return this.insightHistory.getAll();
  }

  /**
   * Reset cognitive state (useful for testing)
   */
  async reset(): Promise<void> {
    // Reset state tracker
    this.stateTracker = await this.container.resolve<StateTracker>(ServiceTokens.STATE_TRACKER);
    this.cognitiveState = this.stateTracker.getState();

    // Reset learning manager
    this.learningManager = await this.container.resolve<LearningManager>(
      ServiceTokens.LEARNING_MANAGER
    );

    // Reset insight detector
    this.insightDetector = await this.container.resolve<InsightDetector>(
      ServiceTokens.INSIGHT_DETECTOR
    );

    this.sessionHistory.clear();
    this.interventionHistory.clear();
    this.insightHistory.clear();
    this.thoughtOutputHistory.clear();
    this.lastInterventionTime = 0;
  }

  // Private methods

  /**
   * Update cognitive state based on new thought
   */
  private async updateCognitiveState(
    thoughtData: ValidatedThoughtData,
    sessionContext?: Partial<ReasoningSession>
  ): Promise<void> {
    await this.stateTracker.update(thoughtData, sessionContext);
  }

  /**
   * Build comprehensive cognitive context
   */
  private async buildCognitiveContext(
    thoughtData: ValidatedThoughtData,
    sessionContext?: Partial<ReasoningSession>
  ): Promise<CognitiveContext> {
    // Get thought history from memory or session
    const thoughtHistory = await this.getThoughtHistory();

    // Determine domain
    const domain = this.inferDomain(thoughtData, sessionContext);

    // Calculate urgency
    const urgency = this.calculateUrgency(thoughtData, sessionContext);

    const context: CognitiveContext = {
      current_thought: thoughtData.thought,
      thought_history: thoughtHistory,
      session: sessionContext || {},
      domain,
      complexity: this.cognitiveState.current_complexity,
      urgency,
      // The plugin API requires a number. Use its neutral midpoint when
      // no caller supplied confidence, never a guess based on word fragments.
      confidence_level: sessionContext?.confidence_level ?? 0.5,
      available_tools: [],
      time_constraints: this.extractTimeConstraints(thoughtData, sessionContext),
      // Recency alone is not evidence of a match. Keep history session-scoped
      // until past outcomes can be linked to the task at hand.
      similar_past_sessions: [],
      success_patterns: [],
      failure_patterns: [],
      curiosity_level: this.cognitiveState.curiosity_level,
      frustration_level: this.cognitiveState.frustration_level,
      engagement_level: this.cognitiveState.engagement_level,
      metacognitive_awareness: this.cognitiveState.metacognitive_awareness,
      self_doubt_level: this.cognitiveState.self_doubt_level,
      creative_pressure: this.cognitiveState.creative_pressure,
      last_thought_output: this.thoughtOutputHistory.getRecent(1)[0] || '',
      context_trace: this.thoughtOutputHistory.getRecent(5),
    };

    return context;
  }

  /**
   * Orchestrate cognitive interventions
   */
  private async orchestrateInterventions(context: CognitiveContext): Promise<PluginIntervention[]> {
    // Use plugin manager to orchestrate interventions
    const interventions = await this.pluginManager.orchestrate(context);

    // Store interventions in history (circular buffer handles bounds automatically)
    for (const intervention of interventions) {
      this.interventionHistory.push(intervention);
    }

    return interventions;
  }

  /**
   * Detect cognitive insights and emergent patterns
   */
  private async detectInsights(
    context: CognitiveContext,
    interventions: PluginIntervention[]
  ): Promise<CognitiveInsight[]> {
    if (!this.config.emergence_detection_enabled) {
      return [];
    }

    const insights = await this.insightDetector.detectInsights(context, interventions);
    for (const insight of insights) {
      this.insightHistory.push(insight);
    }
    return insights;
  }

  /**
   * Update memory with current cognitive state
   */
  private async updateMemory(
    thoughtData: ValidatedThoughtData,
    context: CognitiveContext,
    interventions: PluginIntervention[],
    insights: CognitiveInsight[]
  ): Promise<boolean> {
    if (!this.memoryStore) return false;

    try {
      // Create stored thought
      const storedThought: StoredThought = {
        id: this.generateThoughtId(),
        thought: thoughtData.thought,
        thought_number: thoughtData.thought_number,
        total_thoughts: thoughtData.total_thoughts,
        next_thought_needed: thoughtData.next_thought_needed,
        is_revision: thoughtData.is_revision,
        revises_thought: thoughtData.revises_thought,
        branch_from_thought: thoughtData.branch_from_thought,
        branch_id: thoughtData.branch_id,
        needs_more_thoughts: thoughtData.needs_more_thoughts,
        timestamp: new Date(),
        session_id: this.cognitiveState.session_id,
        confidence: context.confidence_level,
        domain: context.domain,
        complexity: context.complexity,
        context: {
          available_tools: context.available_tools,
          time_constraints: context.time_constraints
            ? {
                urgency: 'medium' as const,
                deadline: context.time_constraints.deadline,
              }
            : undefined,
          problem_type: context.domain,
          cognitive_load: this.calculateCognitiveLoad(interventions),
        },
        output: interventions.map(i => i.content).join('\n'),
        context_trace: this.thoughtOutputHistory.getRecent(5),
        tags: this.generateTags(thoughtData, context, interventions, insights),
        patterns_detected: insights.map(insight => insight.type),
        outcome_quality: this.assessOutcomeQuality(context, interventions, insights),
      };

      await this.memoryStore.storeThought(storedThought);
      return true;
    } catch {
      console.error('Failed to store thought');
      return false;
    }
  }

  /**
   * Learn and adapt from current processing
   */
  private async learnAndAdapt(
    context: CognitiveContext,
    interventions: PluginIntervention[],
    insights: CognitiveInsight[]
  ): Promise<void> {
    if (!this.config.adaptive_learning_enabled) return;

    try {
      this.learningManager.learnInterventionPatterns(context, interventions);
      this.learningManager.learnInsightPatterns(context, insights);
      this.learningManager.updatePerformanceMetrics(context, interventions, insights);
      if (this.shouldAdapt()) {
        await this.performAdaptation();
      }
    } catch (error) {
      console.error('Error in learning and adaptation:', error);
    }
  }

  private async getThoughtHistory(): Promise<StoredThought[]> {
    if (!this.memoryStore) return [];

    try {
      const query = {
        session_ids: [this.cognitiveState.session_id],
        limit: 10,
        sort_by: 'timestamp' as const,
        sort_order: 'desc' as const,
      };
      return await this.memoryStore.queryThoughts(query);
    } catch (error) {
      console.error('Error getting thought history:', error);
      return [];
    }
  }

  private findRepeatedReasoningSignal(
    context: CognitiveContext,
    thought: string
  ): { step: number; similarity: number } | null {
    const normalizedCurrent = this.normalizeThought(thought);
    if (this.getSignificantTokens(normalizedCurrent).size < 2) {
      return null;
    }

    const recentThoughts = context.thought_history.slice(0, 5);
    let strongestMatch: { step: number; similarity: number } | null = null;

    for (const previous of recentThoughts) {
      const normalizedPrevious = this.normalizeThought(previous.thought);
      if (!normalizedPrevious) {
        continue;
      }

      const similarity = this.calculateThoughtSimilarity(normalizedCurrent, normalizedPrevious);
      if (similarity < 0.5 || this.hasNewDetails(thought, previous.thought)) {
        continue;
      }
      if (!strongestMatch || similarity > strongestMatch.similarity) {
        strongestMatch = { step: previous.thought_number, similarity };
      }
    }

    return strongestMatch;
  }

  // Similar wording can describe a new experiment. Keep these exclusions local
  // to repeat warnings so a changed result can still match its hypothesis.
  private hasNewDetails(current: string, previous: string): boolean {
    const numbers = (text: string) => text.match(/[+-]?\d+(?:\.\d+)?%?/g)?.join(' ');
    const negation = /\b(?:no|not|never|without|cannot)\b|n['’]t\b/i;
    if (
      numbers(current) !== numbers(previous) ||
      negation.test(current) !== negation.test(previous)
    ) {
      return true;
    }

    // An extended test description can contain the entire original proposal.
    const before = this.getSignificantTokens(this.normalizeThought(previous));
    const after = this.getSignificantTokens(this.normalizeThought(current));
    return (
      before.size > 0 &&
      after.size >= before.size + 2 &&
      [...before].every(token => after.has(token))
    );
  }

  private normalizeThought(thought: string): string {
    return thought
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private calculateThoughtSimilarity(current: string, previous: string): number {
    if (current === previous) {
      return 1;
    }

    const currentTokens = this.getSignificantTokens(current);
    const previousTokens = this.getSignificantTokens(previous);

    if (currentTokens.size === 0 || previousTokens.size === 0) {
      return 0;
    }

    const intersection = [...currentTokens].filter(token => previousTokens.has(token)).length;
    const union = new Set([...currentTokens, ...previousTokens]).size;
    const tokenSimilarity = union > 0 ? intersection / union : 0;

    const shorter = current.length < previous.length ? current : previous;
    const longer = current.length < previous.length ? previous : current;
    const containment = longer.includes(shorter) ? shorter.length / longer.length : 0;

    return Math.max(tokenSimilarity, containment);
  }

  private getSignificantTokens(text: string): Set<string> {
    const stopWords = new Set([
      'the',
      'and',
      'for',
      'with',
      'that',
      'this',
      'from',
      'into',
      'have',
      'need',
      'should',
      'before',
      'after',
      'then',
      'when',
      'where',
      'what',
      'why',
      'how',
      'are',
      'was',
      'were',
      'will',
      'would',
      'could',
      'about',
      'your',
      'their',
      'them',
      'they',
      'our',
      'you',
      'but',
      'not',
      'all',
      'can',
      'out',
      'use',
    ]);

    return new Set(
      text
        .split(' ')
        .map(token => token.trim())
        .filter(token => token.length > 2 && !stopWords.has(token))
    );
  }

  private abstain(rationale: string): ActionRanking {
    return {
      status: 'abstained',
      primary: { action: 'No recommendation.', rationale, signals: [] },
    };
  }

  private repeatWarning(step: number): string {
    return `This is highly similar to a recent step (#${step}). Record the result or change one condition before repeating it.`;
  }

  private buildActionRanking(
    data: ValidatedThoughtData,
    claims: HypothesisLedgerEntry[],
    repeat: { step: number } | null,
    compareWith: number | undefined
  ): ActionRanking {
    let test = this.rankTestResults(data);
    const split = data.prediction_groups;
    if (split !== undefined && !test?.signals.includes('test_mismatch')) {
      if (!split) return this.abstain('All candidates agree on every supplied check.');
      test = {
        action: `Verify row ${split.row} against an independent source. Keep only candidates that predict the observed result.`,
        rationale: `With one exact outcome, at most ${split.max_remaining} of ${split.candidates} candidates can remain. Passing one check does not prove correctness.`,
        signals: ['prediction_split'],
        prediction_check: split,
      };
    }
    const observed =
      claims.find(entry => entry.contradicting_evidence.length) ??
      claims.find(entry => entry.supporting_evidence.length);
    const check = observed && this.evidenceCheck(observed);
    if (observed && check) {
      const signals = [`hypothesis:${observed.status}`];
      const evidence = { ...check, signals };
      const ranking: ActionRanking = test
        ? { status: 'recommended', primary: test, fallback: evidence }
        : { status: 'recommended', primary: evidence };
      if (observed.contradicting_evidence.length) {
        ranking.do_not_do_yet = {
          action: `Hold off on accepting the claim from step ${observed.created_at_thought}.`,
          rationale: 'A reported contradiction is still open.',
          signals,
        };
      }
      return ranking;
    }
    if (test) {
      if (repeat && data.next_thought_needed) test.signals.push('repeated_reasoning');
      return { status: 'recommended', primary: test };
    }
    if (!data.next_thought_needed) {
      return this.abstain('The sequence ended without a new failure or linked observation.');
    }

    const reference = data.revises_thought ?? data.branch_from_thought;
    if (reference !== undefined) {
      return {
        status: 'recommended',
        primary: {
          action: `Compare step ${reference} and step ${data.thought_number} on the same case. Record where their predictions differ and which matches the result.`,
          rationale: data.is_revision
            ? 'The revision changes an earlier step.'
            : 'The branch offers an alternative to the original step.',
          signals: [data.is_revision ? 'revision' : 'branching'],
        },
      };
    }
    if (repeat) {
      return {
        status: 'recommended',
        primary: {
          action: this.repeatWarning(repeat.step),
          rationale: 'The recent wording matches without a detected change in conditions.',
          signals: ['repeated_reasoning'],
        },
      };
    }
    if (claims.length > 1 || compareWith !== undefined) {
      const steps =
        compareWith === undefined
          ? `step ${data.thought_number}`
          : `steps ${compareWith} and ${data.thought_number}`;
      return {
        status: 'recommended',
        primary: {
          action: `Choose a case where the explanations in ${steps} predict different results. Write down each prediction before running the check.`,
          rationale: 'A case where the predictions agree cannot distinguish these explanations.',
          signals: ['competing_hypotheses'],
        },
      };
    }
    const [claim] = claims;
    if (claim) {
      return {
        status: 'recommended',
        primary: {
          action: claim.next_validation_step,
          rationale: `Step ${claim.created_at_thought} proposed an explanation without a separate observation.`,
          signals: [`hypothesis:${claim.status}`],
        },
      };
    }
    return this.abstain('No supported check matched this step.');
  }

  // Only use the final contiguous block of scalar assertions. An old failure
  // in a pasted transcript must not override a later passing run or resolution.
  private rankTestResults(data: ValidatedThoughtData): RankedAction | undefined {
    const { thought, next_thought_needed: more, repair_hints } = data;
    const lines = thought.trimEnd().split(/\r?\n/);
    let count = 0;
    let failed = 0;
    const checks: TestCheck[] = [];
    const examples: (number | boolean)[][] = [];
    let failure: { offset: number; check: TestCheck } | undefined;
    for (let i = lines.length - 1; i >= 0; i--) {
      let line = lines[i].trim();
      if (i > 0 && /^(received|actual):/i.test(line)) {
        line = lines[--i].trim() + ' ' + line;
      }
      const check = parseTestCheck(line);
      if (!check) {
        // A malformed row must not silently renumber the rest of a repair report.
        if (checks.some(c => c.before !== undefined) && /^\(.*\)\s+returned\b/i.test(line))
          return undefined;
        break;
      }
      if (count < 32) checks.push(check);
      if (check.failed) {
        failed++;
        failure = { offset: count, check };
      }
      count++;
    }
    if (!failure) {
      if (!more || count < 2 || checks.length !== count) return undefined;
      for (const check of checks.reverse()) {
        if (!check.call?.probeTuple || !Number.isFinite(Number(check.actual))) return undefined;
        examples.push(check.call.probeTuple);
      }
      return this.rankTestCoverage(examples);
    }
    const block = checks.length === count ? checks.reverse() : [];
    const comparison = compareRepair(block);
    const first = count - failure.offset;
    const facts = {
      signals: ['test_mismatch'],
      test_failures: {
        first,
        count: failed,
        total: count,
        // Never expose a partial list as if it covered the whole report.
        ...(block.length > 0 && { checks: block.flatMap((c, i) => (c.failed ? [i + 1] : [])) }),
      },
      ...(comparison && { repair_comparison: comparison }),
    };
    if (repair_hints !== true) {
      const regressions = comparison?.regressed ?? [];
      const summary = regressions.length
        ? ` ${regressions.length === 1 ? 'Check' : 'Checks'} ${regressions.join(', ')} regressed.`
        : '';
      return {
        ...facts,
        action: `First failing check ${first} of ${count}.${summary}`,
        rationale: 'The reported output differs from the expected result.',
      };
    }
    const start = `Start with failing check ${first} of ${count}.`;
    if (comparison) {
      return {
        ...facts,
        action: `${start} ${repairHint(failure.check, block, comparison)} Rerun all checks after revising.`,
        rationale:
          'The comparison uses only the reported before and after results for these inputs.',
      };
    }
    const hint = mismatchHint(failure.check, block);
    return {
      ...facts,
      action: `${start} ${hint} Derive the simplest rule from the specification and verify it against every example and one extra edge case.`,
      rationale: 'A concrete mismatch gives a reproducible starting point for the fix.',
    };
  }

  private rankTestCoverage(examples: (number | boolean)[][]): RankedAction | undefined {
    const first = examples[0];
    if (
      examples.some(
        xs => xs.length !== first.length || xs.some((x, i) => typeof x !== typeof first[i])
      )
    )
      return undefined;
    const plan = planTestProbes(examples);
    if (!plan.length) return undefined;
    const probes: string[] = [];
    const zero = first.findIndex(
      (x, i) => typeof x === 'number' && examples.every(xs => xs[i] !== 0)
    );
    if (zero >= 0) probes.push('zero for argument ' + (zero + 1));
    if (examples.some(xs => xs.some(x => typeof x === 'number' && x < 0)))
      probes.push('a larger negative magnitude');
    if (plan.some(p => p.change === 'toggle')) probes.push('the opposite flag value');
    for (let i = 1; i < first.length && probes.length < 4; i++) {
      if (
        typeof first[i - 1] === 'number' &&
        typeof first[i] === 'number' &&
        examples.every(xs => xs[i - 1] !== xs[i])
      ) {
        probes.push('equal values for arguments ' + i + ' and ' + (i + 1));
      }
    }
    if (!probes.length) probes.push('the minimum and maximum valid inputs');
    return {
      action:
        'Before accepting the fix, check which of these cases the specification allows: ' +
        probes.join(', ') +
        '. Derive the expected result independently and compare it with the patch.',
      rationale: 'The reported examples agree but leave these boundaries untested.',
      signals: ['test_coverage'],
      test_probes: plan,
    };
  }

  private snapshotCognitiveState(): CognitiveState {
    return {
      ...this.cognitiveState,
      confidence_trajectory: [...(this.cognitiveState.confidence_trajectory || [])],
      hypothesis_ledger: (this.cognitiveState.hypothesis_ledger || []).map(entry => ({
        ...entry,
        supporting_evidence: entry.supporting_evidence.map(item => ({ ...item })),
        contradicting_evidence: entry.contradicting_evidence.map(item => ({ ...item })),
      })),
      recent_mode_shifts: (this.cognitiveState.recent_mode_shifts || []).map(shift => ({
        ...shift,
      })),
    };
  }

  private updateReasoningMode(
    thoughtData: ValidatedThoughtData,
    context: CognitiveContext,
    insights: CognitiveInsight[],
    topHypothesis: HypothesisLedgerEntry | undefined,
    repeatedReasoning: boolean
  ): void {
    const previousMode = this.cognitiveState.reasoning_mode || 'exploration';
    const nextMode = this.inferReasoningMode(
      thoughtData,
      context,
      insights,
      topHypothesis,
      repeatedReasoning
    );

    this.cognitiveState.reasoning_mode = nextMode.mode;

    if (previousMode === nextMode.mode) {
      return;
    }

    const nextShift: ReasoningModeShift = {
      from: previousMode,
      to: nextMode.mode,
      reason: nextMode.reason,
      thought_number: thoughtData.thought_number,
    };

    this.cognitiveState.recent_mode_shifts = [
      ...(this.cognitiveState.recent_mode_shifts || []),
      nextShift,
    ].slice(-5);
  }

  private inferReasoningMode(
    thoughtData: ValidatedThoughtData,
    context: CognitiveContext,
    insights: CognitiveInsight[],
    topHypothesis: HypothesisLedgerEntry | undefined,
    repeatedReasoning: boolean
  ): { mode: ReasoningMode; reason: string } {
    const remainingThoughts = Math.max(0, thoughtData.total_thoughts - thoughtData.thought_number);
    const thought = thoughtData.thought.toLowerCase();

    if (thoughtData.is_revision) {
      return {
        mode: 'revision',
        reason: `thought ${thoughtData.thought_number} explicitly revises an earlier assumption`,
      };
    }

    if (thoughtData.branch_from_thought) {
      return {
        mode: 'branching',
        reason: `thought ${thoughtData.thought_number} explores an alternate branch from thought ${thoughtData.branch_from_thought}`,
      };
    }

    if (topHypothesis?.contradicting_evidence.length) {
      return { mode: 'validation', reason: 'a reported counterexample needs to be checked' };
    }
    if (topHypothesis?.supporting_evidence.length) {
      return { mode: 'validation', reason: 'a supporting observation still needs a control' };
    }

    if (
      !thoughtData.next_thought_needed ||
      (remainingThoughts <= 1 && (context.confidence_level >= 0.55 || insights.length > 0))
    ) {
      return {
        mode: 'convergence',
        reason: 'the reasoning sequence is near completion and should consolidate into a decision',
      };
    }

    if (this.hasValidationIntent(thought) || context.confidence_level < 0.4) {
      return {
        mode: 'validation',
        reason:
          context.confidence_level < 0.4
            ? 'low confidence means the next step should verify evidence before adding scope'
            : 'the current thought is framed around testing, verification, or evidence gathering',
      };
    }

    if (topHypothesis && repeatedReasoning) {
      return {
        mode: 'validation',
        reason: `recent reasoning repeats the claim from step ${topHypothesis.created_at_thought}`,
      };
    }

    return {
      mode: 'exploration',
      reason: 'the current step is still mapping constraints, options, or unknowns',
    };
  }

  private hasValidationIntent(thought: string): boolean {
    return /\b(test|verify|validate|evidence|measure|prove|confirm|check|reproduce|compare|inspect|benchmark)\b/i.test(
      thought
    );
  }

  // Return the entries touched by this call. A retained claim alone does not
  // justify a recommendation on an unrelated step, even if numbers are reused.
  private updateHypothesisLedger(thoughtData: ValidatedThoughtData): HypothesisLedgerEntry[] {
    const updatedLedger = [...this.cognitiveState.hypothesis_ledger];
    const link = thoughtData.evidence;
    if (link) {
      const index = updatedLedger.findIndex(entry => entry.id === link.hypothesis_id);
      if (index < 0)
        throw new InvalidEvidenceError('Choose a hypothesis id from the current ledger.');
      const [target] = updatedLedger.splice(index, 1);
      updatedLedger.unshift(
        this.recordEvidence(target, link.relation, {
          observation: thoughtData.thought,
          thought_number: thoughtData.thought_number,
          source: 'explicit',
        })
      );
      this.cognitiveState.hypothesis_ledger = updatedLedger;
      return [updatedLedger[0]];
    }
    const candidates = this.extractHypothesisCandidates(thoughtData);

    for (const candidate of candidates) {
      let matchingIndex = -1;
      if (thoughtData.revises_thought !== undefined) {
        matchingIndex = this.findRevisionTargetHypothesisIndex(
          updatedLedger,
          thoughtData.revises_thought
        );
      } else if (!thoughtData.branch_from_thought) {
        matchingIndex = this.findMatchingHypothesisIndex(updatedLedger, candidate);
      }

      if (matchingIndex >= 0) {
        updatedLedger[matchingIndex] = this.mergeHypothesisEntry(
          updatedLedger[matchingIndex],
          candidate,
          thoughtData
        );
      } else if (
        thoughtData.is_revision ||
        thoughtData.branch_from_thought ||
        this.isClaim(candidate)
      ) {
        updatedLedger.push(this.createHypothesisEntry(candidate, thoughtData));
      }
    }

    // Caller-supplied step numbers can go backwards on a branch.
    const previous = this.cognitiveState.hypothesis_ledger;
    const current = updatedLedger.filter(entry => !previous.includes(entry));
    this.cognitiveState.hypothesis_ledger = [
      ...current,
      ...updatedLedger.filter(entry => previous.includes(entry)),
    ].slice(0, 6);
    return current;
  }

  private extractHypothesisCandidates(thoughtData: ValidatedThoughtData): string[] {
    if (thoughtData.is_revision || thoughtData.branch_from_thought) {
      return [thoughtData.thought.trim()];
    }
    const thoughtSentences = thoughtData.thought
      .split(/[.!]\s+|(?<=\?)\s+/)
      .map(sentence => sentence.trim())
      .filter(sentence => sentence.length > 0);

    // A reason may update an existing claim without introducing a new one.
    return thoughtSentences
      .filter(
        sentence =>
          !sentence.endsWith('?') && (this.isClaim(sentence) || /\bbecause\s+/i.test(sentence))
      )
      .slice(0, 6);
  }

  private isClaim(sentence: string): boolean {
    const cue =
      /\b(root cause (?:is|appears|looks|still)|caused by|due to|likely|probably|assume|hypothesis:|points to)\s+\S/i;
    const unresolved = /\b(?:is|still|remains|hypothesis:)\s+(?:unknown|unclear|undetermined)$/i;
    if (!cue.test(sentence) || unresolved.test(this.observationKey(sentence))) return false;
    return this.getSignificantTokens(this.normalizeThought(sentence)).size >= 2;
  }

  private findMatchingHypothesisIndex(
    ledger: HypothesisLedgerEntry[],
    candidateStatement: string
  ): number {
    // Keep competing explanations separate even when most of their words match.
    // Only attach an inferred reason when the claim itself has one clear match.
    const candidate = this.observationKey(candidateStatement);
    const exact = ledger.findIndex(entry => this.observationKey(entry.statement) === candidate);
    if (exact >= 0 || !/\bbecause\s+/i.test(candidate)) return exact;

    const subject = (text: string) =>
      this.observationKey(text.split(/\bbecause\s+/i, 1)[0]).replace(
        /^(?:the )?root cause (?:is likely|still looks like|appears to be|is) /i,
        ''
      );
    const claim = subject(candidate);
    if (!claim) return -1;
    const matches = ledger.filter(entry => subject(entry.statement) === claim);
    return matches.length === 1 ? ledger.indexOf(matches[0]) : -1;
  }

  private findRevisionTargetHypothesisIndex(
    ledger: HypothesisLedgerEntry[],
    reference: number
  ): number {
    // A revision names a step, which can contain several competing claims.
    // Keep ambiguous revisions separate instead of guessing which one changed.
    const targets = ledger.filter(
      entry => entry.created_at_thought === reference || entry.last_updated_thought === reference
    );
    return targets.length === 1 ? ledger.indexOf(targets[0]) : -1;
  }

  private createHypothesisEntry(
    statement: string,
    thoughtData: ValidatedThoughtData
  ): HypothesisLedgerEntry {
    return {
      id: randomUUID(),
      created_at_thought: thoughtData.thought_number,
      statement: statement.replace(/\s+/g, ' '),
      status: 'active',
      confidence: 0.5, // Required by the legacy state type. Never rank or validate by this value.
      supporting_evidence: [],
      contradicting_evidence: [],
      next_validation_step: `Test the claim from step ${thoughtData.thought_number} on the same input with and without the suspected cause. Record whether the outcome changes.`,
      last_updated_thought: thoughtData.thought_number,
    };
  }

  private mergeHypothesisEntry(
    existing: HypothesisLedgerEntry,
    statement: string,
    thoughtData: ValidatedThoughtData
  ): HypothesisLedgerEntry {
    if (this.observationKey(existing.statement) === this.observationKey(statement)) {
      return { ...existing, last_updated_thought: thoughtData.thought_number };
    }

    const reason = statement.match(/\bbecause\s+([\s\S]+)/i)?.[1].trim();
    // A negation can describe either the symptom or its cause. Require an
    // explicit link in that case. For revisions, inspect the correction itself.
    const wording = thoughtData.is_revision ? statement.split(/\bbecause\b/i, 1)[0] : statement;
    const negated = /\b(no|not|never|neither|without)\b|n['’]t\b/i.test(wording);
    if (!thoughtData.is_revision && negated) return existing;
    const contradiction =
      !negated &&
      /\b(was wrong|is wrong|still occurs|contradicts?|disproved|ruled out)\b/i.test(wording);
    if (thoughtData.is_revision && !contradiction) {
      // A replacement claim cannot inherit the old claim's evidence or links.
      return { ...this.createHypothesisEntry(statement, thoughtData), status: 'revised' };
    }
    if (!thoughtData.is_revision && existing.last_updated_thought === thoughtData.thought_number) {
      return existing;
    }
    return this.recordEvidence(existing, contradiction ? 'contradicts' : 'supports', {
      observation: reason || statement,
      thought_number: thoughtData.thought_number,
      source: thoughtData.is_revision ? 'revision' : 'wording',
    });
  }

  private observationKey(text: string): string {
    return text
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/[.!?]$/, '');
  }

  private validateEvidence(
    link: NonNullable<ValidatedThoughtData['evidence']>,
    text: string
  ): void {
    const target = this.cognitiveState.hypothesis_ledger.find(
      entry => entry.id === link.hypothesis_id
    );
    if (!target) throw new InvalidEvidenceError('Choose a hypothesis id from the current ledger.');
    const key = this.observationKey(text);
    if (!key || key === this.observationKey(target.statement)) {
      throw new InvalidEvidenceError('Supply an observation distinct from the hypothesis.');
    }
    const opposite =
      link.relation === 'supports' ? target.contradicting_evidence : target.supporting_evidence;
    if (opposite.some(item => this.observationKey(item.observation) === key)) {
      throw new InvalidEvidenceError('This observation is already recorded on the opposite side.');
    }
  }

  private recordEvidence(
    entry: HypothesisLedgerEntry,
    relation: 'supports' | 'contradicts',
    item: HypothesisEvidence
  ): HypothesisLedgerEntry {
    const key = this.observationKey(item.observation);
    const observations = [...entry.supporting_evidence, ...entry.contradicting_evidence];
    if (
      !key ||
      key === this.observationKey(entry.statement) ||
      observations.some(other => this.observationKey(other.observation) === key)
    )
      return entry;

    const updated = { ...entry, last_updated_thought: item.thought_number };
    const side = relation === 'supports' ? 'supporting_evidence' : 'contradicting_evidence';
    updated[side] = [...entry[side], item].slice(-3);
    if (updated.contradicting_evidence.length) {
      updated.status = updated.supporting_evidence.length ? 'contested' : 'challenged';
    }
    updated.next_validation_step = this.evidenceCheck(updated)!.action;
    return updated;
  }

  private evidenceCheck(
    entry: HypothesisLedgerEntry
  ): Pick<RankedAction, 'action' | 'rationale'> | undefined {
    const support = entry.supporting_evidence.at(-1)?.thought_number;
    const counter = entry.contradicting_evidence.at(-1)?.thought_number;
    const claim = `the claim from step ${entry.created_at_thought}`;
    if (support && counter) {
      return {
        action: `Replay steps ${Math.min(support, counter)} and ${Math.max(support, counter)} with the same input and environment. Change one condition at a time to isolate the disagreement.`,
        rationale: `Step ${support} supports ${claim}, but step ${counter} contradicts it. Both are reported observations.`,
      };
    }
    if (counter) {
      return {
        action: `Reproduce the counterexample from step ${counter} with the suspected cause removed. If the symptom persists, test another explanation.`,
        rationale: `The report in step ${counter} contradicts ${claim}. Check whether the claim needs to change.`,
      };
    }
    if (support) {
      return {
        action: `Run a negative control for step ${support}. Remove the suspected cause while keeping other conditions fixed and check whether the effect disappears.`,
        rationale: `The report in step ${support} supports ${claim}. A matching observation alone cannot establish causation.`,
      };
    }
    return undefined;
  }

  private inferDomain(
    thoughtData: ValidatedThoughtData,
    sessionContext?: Partial<ReasoningSession>
  ): string | undefined {
    if (sessionContext?.domain) return sessionContext.domain;

    const thought = thoughtData.thought.toLowerCase();
    if (thought.includes('code') || thought.includes('programming')) return 'software';
    if (thought.includes('design') || thought.includes('user')) return 'design';
    if (thought.includes('business') || thought.includes('strategy')) return 'business';
    if (thought.includes('data') || thought.includes('analysis')) return 'analytics';

    return undefined;
  }

  private calculateUrgency(
    thoughtData: ValidatedThoughtData,
    sessionContext?: Partial<ReasoningSession>
  ): 'low' | 'medium' | 'high' {
    const thought = thoughtData.thought.toLowerCase();

    // Check for explicit urgency indicators in the thought
    if (
      thought.includes('urgent') ||
      thought.includes('critical') ||
      thought.includes('immediate')
    ) {
      return 'high';
    }

    // Factor in session context for more accurate urgency assessment
    if (sessionContext) {
      // High urgency if this is a late thought in a session with many revisions
      if (sessionContext.revision_count && sessionContext.revision_count > 3) {
        return 'high';
      }

      // Medium urgency if session has been running for a while without goal achievement
      if (sessionContext.start_time && sessionContext.goal_achieved === false) {
        const sessionDuration = Date.now() - sessionContext.start_time.getTime();
        const hoursRunning = sessionDuration / (1000 * 60 * 60);
        if (hoursRunning > 1) {
          return 'medium';
        }
      }

      // Higher urgency for sessions with low confidence
      if (sessionContext.confidence_level && sessionContext.confidence_level < 0.3) {
        return 'medium';
      }
    }

    // Check for time-sensitive keywords
    if (thought.includes('soon') || thought.includes('quickly') || thought.includes('asap')) {
      return 'medium';
    }

    // Default to low urgency for exploratory thoughts
    return 'low';
  }

  private extractTimeConstraints(
    thoughtData: ValidatedThoughtData,
    sessionContext?: Partial<ReasoningSession>
  ): { max_thoughts?: number; deadline?: Date } | undefined {
    const constraints: { max_thoughts?: number; deadline?: Date } = {};

    // Check session context first
    if (sessionContext?.total_thoughts) {
      constraints.max_thoughts = sessionContext.total_thoughts;
    }

    // Extract from thought content using regex patterns
    const thought = thoughtData.thought.toLowerCase();

    // Look for thought limits in the content
    const thoughtLimitMatch = thought.match(/(?:maximum|max|limit.*?)(\d+).*?thoughts?/);
    if (thoughtLimitMatch) {
      constraints.max_thoughts = parseInt(thoughtLimitMatch[1], 10);
    }

    // Look for time-based deadlines
    const timePatterns = [
      { pattern: /(?:deadline|due|finish.*?by).*?(\d{1,2}:\d{2})/i, type: 'time' },
      { pattern: /(?:today|by.*?end.*?day)/i, type: 'today' },
      { pattern: /(?:tomorrow|next.*?day)/i, type: 'tomorrow' },
      { pattern: /(?:this.*?week|by.*?week)/i, type: 'week' },
      { pattern: /urgent|asap|immediately/i, type: 'urgent' },
    ];

    for (const { pattern, type } of timePatterns) {
      if (pattern.test(thought)) {
        const now = new Date();
        switch (type) {
          case 'today':
            constraints.deadline = new Date(
              now.getFullYear(),
              now.getMonth(),
              now.getDate(),
              23,
              59,
              59
            );
            break;
          case 'tomorrow':
            constraints.deadline = new Date(
              now.getFullYear(),
              now.getMonth(),
              now.getDate() + 1,
              23,
              59,
              59
            );
            break;
          case 'week':
            constraints.deadline = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
            break;
          case 'urgent':
            constraints.deadline = new Date(now.getTime() + 30 * 60 * 1000); // 30 minutes for urgent
            break;
          case 'time': {
            // Try to parse specific time if mentioned
            const timeMatch = thought.match(/(\d{1,2}):(\d{2})/);
            if (timeMatch) {
              const hours = parseInt(timeMatch[1], 10);
              const minutes = parseInt(timeMatch[2], 10);
              constraints.deadline = new Date(
                now.getFullYear(),
                now.getMonth(),
                now.getDate(),
                hours,
                minutes
              );
              // If time is in the past, assume next day
              if (constraints.deadline < now) {
                constraints.deadline.setDate(constraints.deadline.getDate() + 1);
              }
            }
            break;
          }
        }
        break; // Use first match
      }
    }

    // Default thought limit based on complexity if none specified
    if (!constraints.max_thoughts && thoughtData.total_thoughts) {
      constraints.max_thoughts = thoughtData.total_thoughts;
    }

    return Object.keys(constraints).length > 0 ? constraints : undefined;
  }

  // Learning and adaptation methods
  private async learnFromFeedback(
    interventions: PluginIntervention[],
    outcome: string,
    impact_score: number,
    context: CognitiveContext
  ): Promise<void> {
    this.learningManager.learnFromFeedback(interventions, outcome, impact_score, context);
  }

  private shouldAdapt(): boolean {
    return this.learningManager.shouldAdapt() && this.config.self_optimization_enabled;
  }

  private async performAdaptation(): Promise<void> {
    await this.learningManager.performAdaptation();
  }

  // Utility methods
  private generateThoughtId(): string {
    return `thought_${randomUUID()}`;
  }

  private calculateCognitiveLoad(interventions: PluginIntervention[]): number {
    return interventions.reduce(total => total + 0.1, 0);
  }

  private generateTags(
    thoughtData: ValidatedThoughtData,
    context: CognitiveContext,
    interventions: PluginIntervention[],
    insights: CognitiveInsight[]
  ): string[] {
    const tags: string[] = [];

    if (context.domain) tags.push(context.domain);
    if (context.complexity > 7) tags.push('complex');
    if (context.confidence_level > 0.8) tags.push('high_confidence');
    if (interventions.length > 0) tags.push('cognitive_intervention');
    if (insights.length > 0) tags.push('insight_generated');
    if (thoughtData.is_revision) tags.push('revision');
    if (thoughtData.branch_from_thought) tags.push('branching');

    return tags;
  }

  private assessOutcomeQuality(
    context: CognitiveContext,
    interventions: PluginIntervention[],
    insights: CognitiveInsight[]
  ): 'excellent' | 'good' | 'fair' | 'poor' {
    let score = 0.5; // Base score

    if (insights.length > 0) score += 0.3;
    if (interventions.length > 0) score += 0.1;
    if (context.complexity > 6 && context.confidence_level < 0.9) score += 0.1;

    if (score > 0.8) return 'excellent';
    if (score > 0.6) return 'good';
    if (score > 0.4) return 'fair';
    return 'poor';
  }

  // Setup methods
  private setupEventListeners(): void {
    // Listen to plugin manager events
    this.pluginManager.on('orchestration_complete', data => {
      this.emit('plugins_orchestrated', data);
    });

    this.pluginManager.on('orchestration_error', data => {
      this.emit('plugin_orchestration_error', data);
    });

    // Listen to individual plugin events
    this.personaPlugin.on('metrics_updated', metrics => {
      this.emit('persona_metrics_updated', metrics);
    });
  }

  /**
   * Enforce array size limits to prevent memory leaks
   */
  private enforceMemoryLimits(): void {
    // Memory management is now handled automatically by circular buffers
    // Get buffer statistics for monitoring
    const interventionStats = this.interventionHistory.getStats();
    const insightStats = this.insightHistory.getStats();
    const thoughtStats = this.thoughtOutputHistory.getStats();

    // Log memory efficiency if overflow occurred
    if (
      interventionStats.overflowCount > 0 ||
      insightStats.overflowCount > 0 ||
      thoughtStats.overflowCount > 0
    ) {
      console.error('🔄 Memory buffers overflow detected:', {
        interventionOverflow: interventionStats.overflowCount,
        insightOverflow: insightStats.overflowCount,
        thoughtOverflow: thoughtStats.overflowCount,
      });
    }

    // Cleanup old sessions
    if (this.sessionHistory.size > this.MAX_SESSION_HISTORY) {
      const sortedSessions = Array.from(this.sessionHistory.entries()).sort(
        (a, b) => a[1].start_time.getTime() - b[1].start_time.getTime()
      );

      const toRemove = sortedSessions.slice(0, sortedSessions.length - this.MAX_SESSION_HISTORY);
      toRemove.forEach(([id]) => this.sessionHistory.delete(id));
    }
  }

  /**
   * Cleanup method to prevent memory leaks and dispose resources
   * Implements Disposable interface
   */
  public async dispose(): Promise<void> {
    // Remove all listeners from this orchestrator
    this.removeAllListeners();

    // Remove listeners we added to other components
    if (this.pluginManager) {
      this.pluginManager.removeAllListeners('orchestration_complete');
      this.pluginManager.removeAllListeners('orchestration_error');
    }

    if (this.personaPlugin) {
      this.personaPlugin.removeAllListeners('metrics_updated');
    }

    // Destroy all plugins if available
    if (this.pluginManager && typeof this.pluginManager.destroy === 'function') {
      await this.pluginManager.destroy();
    }

    // Dispose state service
    if (this.stateService) {
      await this.stateService.dispose();
    }

    // Dispose dependency container
    await this.container.dispose();
  }

  /**
   * Legacy destroy method for backward compatibility
   */
  public async destroy(): Promise<void> {
    await this.dispose();
  }
}
