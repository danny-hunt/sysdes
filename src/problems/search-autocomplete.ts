import type { ProblemSpec } from '../engine/types'

/**
 * The p99 problem: search queries have fat, high-variance service times.
 * Brute force is expensive; a cache in front changes the game.
 */
export const searchAutocomplete: ProblemSpec = {
  id: 'search-autocomplete',
  title: 'Search Autocomplete',
  narrative:
    'Every keystroke in the search box fires a suggestion query. Search-index ' +
    'queries are slow and wildly variable — the p99 is where autocomplete dies ' +
    '(nobody waits 500ms between keystrokes). Suggestions repeat heavily across ' +
    'users, and the index also ingests document updates. Keep the tail fast ' +
    'without buying a warehouse of search nodes.',
  difficulty: 2,
  durationS: 600,
  seed: 13,
  budgetUsdMo: 10_000,
  requestClasses: [
    {
      id: 'suggest',
      kind: 'read',
      payloadKB: 2,
      arrival: {
        points: [
          { tS: 0, rps: 4_000 },
          { tS: 240, rps: 7_000 },
          { tS: 480, rps: 7_000 },
          { tS: 600, rps: 5_000 },
        ],
        jitterPct: 0.05,
      },
    },
    {
      id: 'index',
      kind: 'write',
      payloadKB: 20,
      arrival: { points: [{ tS: 0, rps: 100 }], jitterPct: 0.1 },
    },
  ],
  slos: [
    { kind: 'latency', classId: 'suggest', pct: 99, maxMs: 250, window: 'rolling60s' },
    { kind: 'latency', classId: 'suggest', pct: 50, maxMs: 25, window: 'rolling60s' },
    { kind: 'availability', minPct: 99.9 },
    { kind: 'cost', maxUsdMo: 10_000 },
  ],
  hints: [
    'Popular prefixes repeat constantly — a cache absorbs most keystrokes.',
    'The search index’s variance multiplier means its p99 is several times its mean.',
    'Size the index for the cache MISS rate, not the full query rate.',
  ],
}
