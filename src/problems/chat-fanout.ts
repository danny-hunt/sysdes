import type { ProblemSpec } from '../engine/types'

/**
 * Long-lived connections and the reconnect storm: capacity planning in
 * connections, not RPS, plus surviving the loss of half the gateway fleet.
 */
export const chatFanout: ProblemSpec = {
  id: 'chat-fanout',
  title: 'Chat Fan-out',
  narrative:
    'A team-chat product. Clients hold WebSocket connections (~5 min sessions) ' +
    'and send messages that fan out to recipients. At t=300s a bad deploy kills ' +
    'half your gateway fleet for two minutes: every disconnected client ' +
    'reconnects at once. Survive the storm without dropping messages or ' +
    'connections for the users who stayed.',
  difficulty: 3,
  durationS: 600,
  seed: 11,
  budgetUsdMo: 8_000,
  requestClasses: [
    {
      id: 'connect',
      kind: 'stream',
      payloadKB: 1,
      arrival: { points: [{ tS: 0, rps: 250 }], jitterPct: 0.05 },
    },
    {
      id: 'message',
      kind: 'write',
      payloadKB: 2,
      arrival: {
        points: [
          { tS: 0, rps: 1_500 },
          { tS: 300, rps: 2_000 },
          { tS: 600, rps: 2_000 },
        ],
        jitterPct: 0.05,
      },
    },
  ],
  slos: [
    { kind: 'latency', classId: 'message', pct: 99, maxMs: 250, window: 'rolling60s' },
    { kind: 'availability', classId: 'message', minPct: 99.5 },
    { kind: 'availability', classId: 'connect', minPct: 98 },
    { kind: 'cost', maxUsdMo: 8_000 },
  ],
  events: [{ atS: 300, type: 'killInstances', target: { kind: 'wsgateway' }, fraction: 0.6, durationS: 120 }],
  hints: [
    'Steady connections ≈ connect rate × average session length. Now halve your fleet — do the survivors fit?',
    'The reconnect storm arrives on top of organic connects; the reconnect window spreads it out.',
    'Message delivery shares the surviving instances with the storm.',
  ],
}
