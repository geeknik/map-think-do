import { z } from 'zod';

// Only this explicitly shared field can carry prose between sessions. Check
// both incoming feedback and stored data, which can predate the current API.
export const ReusableDecision = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .refine(text => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text));

export interface OutcomeCandidate {
  session_id: string;
  actual_outcome: string;
  thought: string | null;
  opening: string | null;
  reusable_decision: string | null;
}

export interface PriorOutcome {
  outcome: 'success' | 'failure' | 'partial';
  matched_on: 'reported_step' | 'opening_step';
  matched_terms: string[];
  reusable_decision?: string;
}

// Common task instructions and assertion syntax are weak evidence of a shared problem.
const ignored = new Set(
  (
    'the and for that with this from into when after before then have has had are was were will ' +
    'would could should can does how why what where need please help investigate check verify ' +
    'test tests fix bug issue problem error failure fails failed failing expected actual got ' +
    'received true false result results function code return returns cause ' +
    'patch run rerun apply change changes try next step approach again only also some any all'
  ).split(' ')
);

function describe(text: string) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  const terms = new Set(
    words.filter(
      word => word.length >= 3 && word.length <= 40 && /\p{L}/u.test(word) && !ignored.has(word)
    )
  );
  return {
    terms,
    // Keep the order of literal observations. A passing check must not
    // inherit the failure report for the same input with a different output.
    literals: text
      .toLowerCase()
      .match(/-?\d+(?:\.\d+)?|\b(?:true|false|null|undefined)\b|[<>!=]=*/g)
      ?.join(','),
    negative: /\b(?:not|never|without|no|cannot)\b|n['’]t\b/i.test(text),
  };
}

function match(query: ReturnType<typeof describe>, text: string | null) {
  if (!text || typeof text !== 'string') return;
  const candidate = describe(text);
  if (query.negative !== candidate.negative || query.literals !== candidate.literals) return;
  const shared = [...query.terms].filter(term => candidate.terms.has(term));
  // Require two thirds of both sets. A short generic fragment buried in a
  // longer transcript must not be enough to trigger recall.
  const size = Math.max(query.terms.size, candidate.terms.size);
  if (shared.length < 3 || shared.length * 3 < size * 2) return;
  return { shared, overlap: shared.length / size };
}

export function selectPriorOutcomes(
  thought: string,
  rows: () => Iterable<OutcomeCandidate>
): PriorOutcome[] {
  // An unconsumed SQLite iterator blocks subsequent writes on this connection.
  // Only open it once we know we will iterate.
  if (thought.length > 2048) return [];
  const query = describe(thought);
  if (query.terms.size < 3) return [];
  const seen = new Set<string>();
  const matches: { result: PriorOutcome; overlap: number }[] = [];
  // Newest report wins even if a correction removed the decision or no longer matches.
  for (const row of rows()) {
    if (seen.has(row.session_id)) continue;
    seen.add(row.session_id);
    const outcome = row.actual_outcome;
    if (outcome !== 'success' && outcome !== 'failure' && outcome !== 'partial') continue;
    const decision =
      row.reusable_decision && ReusableDecision.safeParse(row.reusable_decision).data;
    const direct = match(query, row.thought);
    const opening = decision ? match(query, row.opening) : undefined;
    const best = opening && (!direct || opening.overlap > direct.overlap) ? opening : direct;
    if (!best) continue;
    matches.push({
      overlap: best.overlap,
      result: {
        outcome,
        matched_on: best === direct ? 'reported_step' : 'opening_step',
        matched_terms: best.shared.slice(0, 6),
        ...(decision && { reusable_decision: decision }),
      },
    });
  }

  // Keep the best example of each outcome so several successes cannot hide
  // a relevant failure. Stable sorting keeps the newest on equal overlap.
  matches.sort((a, b) => b.overlap - a.overlap);
  const selected: PriorOutcome[] = [];
  for (const { result } of matches) {
    if (!selected.some(item => item.outcome === result.outcome)) selected.push(result);
  }
  return selected;
}

export function recallAdvice(matches: PriorOutcome[]): string | undefined {
  // Never interpolate historical text into instructions.
  if (matches.length > 1) {
    return 'Similar steps had mixed outcomes. Compare the reports in prior_outcomes and test one differing condition at a time.';
  }
  switch (matches[0]?.outcome) {
    case 'success':
      return 'A similar step succeeded according to prior_outcomes. Reproduce that result under current conditions before relying on it.';
    case 'failure':
      return 'A similar step failed according to prior_outcomes. Identify what changed before retrying it.';
    case 'partial':
      return 'A similar step had a partial result. Check prior_outcomes and test the remaining cases separately.';
  }
}
