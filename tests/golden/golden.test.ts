import { describe, expect, it } from 'vitest'
import { SimEngine } from '../../src/engine/engine'
import { evaluateScorecard, type Scorecard } from '../../src/engine/slo'
import type { DesignGraph, ProblemSpec } from '../../src/engine/types'
import { chatFanout } from '../../src/problems/chat-fanout'
import { flashSale } from '../../src/problems/flash-sale'
import { imageFeed } from '../../src/problems/image-feed'
import { publicApi } from '../../src/problems/public-api'
import { searchAutocomplete } from '../../src/problems/search-autocomplete'
import { urlShortener } from '../../src/problems/url-shortener'
import {
  chatNaive,
  chatReference,
  flashSaleNaive,
  flashSaleReference,
  imageFeedNaive,
  imageFeedReference,
  publicApiNaive,
  publicApiReference,
  searchNaive,
  searchReference,
  shortenerNaive,
  shortenerReference,
} from './designs'

function runScorecard(design: DesignGraph, problem: ProblemSpec): Scorecard {
  const eng = new SimEngine(design, problem)
  eng.run()
  return evaluateScorecard(eng)
}

function expectPasses(card: Scorecard): void {
  const failing = card.results
    .filter((r) => !r.pass)
    .map((r) => `${r.label} (measured ${r.measured.toFixed(1)}): ${r.attribution}`)
  expect(failing, failing.join('\n')).toHaveLength(0)
}

describe('golden: URL shortener', () => {
  it('reference design passes every SLO', () => {
    const eng = new SimEngine(shortenerReference, urlShortener)
    eng.run()
    const card = evaluateScorecard(eng)
    const failing = card.results.filter((r) => !r.pass).map((r) => `${r.label} (measured ${r.measured.toFixed(1)}): ${r.attribution}`)
    expect(failing, failing.join('\n')).toHaveLength(0)
    expect(card.grade).toBe('A')
  })

  it('naive design (no cache, tiny pool) fails read latency, attributed to the DB', () => {
    const eng = new SimEngine(shortenerNaive, urlShortener)
    eng.run()
    const card = evaluateScorecard(eng)
    expect(card.pass).toBe(false)
    const latency = card.results.find((r) => r.slo.kind === 'latency' && r.slo.classId === 'redirect')!
    expect(latency.pass).toBe(false)
    expect(latency.attribution ?? '').toContain('Postgres')
  })
})

describe('golden: flash sale', () => {
  it('reference design (queue-buffered checkout) passes every SLO', () => {
    const eng = new SimEngine(flashSaleReference, flashSale)
    eng.run()
    const card = evaluateScorecard(eng)
    const failing = card.results.filter((r) => !r.pass).map((r) => `${r.label} (measured ${r.measured.toFixed(1)}): ${r.attribution}`)
    expect(failing, failing.join('\n')).toHaveLength(0)
  })

  it('naive design (synchronous checkout, no queue) fails checkout SLOs', () => {
    const eng = new SimEngine(flashSaleNaive, flashSale)
    eng.run()
    const card = evaluateScorecard(eng)
    expect(card.pass).toBe(false)
    const queueLag = card.results.find((r) => r.slo.kind === 'queueLag')!
    expect(queueLag.pass).toBe(false)
    expect(queueLag.attribution).toContain('no queue')
    const checkoutSlos = card.results.filter(
      (r) => (r.slo.kind === 'latency' || r.slo.kind === 'availability') && r.slo.classId === 'checkout',
    )
    expect(checkoutSlos.some((r) => !r.pass)).toBe(true)
  })
})

describe('golden: image feed', () => {
  it('reference (CDN-fronted) passes', () => {
    expectPasses(runScorecard(imageFeedReference, imageFeed))
  })
  it('naive (origin-served) blows the budget', () => {
    const card = runScorecard(imageFeedNaive, imageFeed)
    expect(card.pass).toBe(false)
    expect(card.results.find((r) => r.slo.kind === 'cost')!.pass).toBe(false)
  })
})

describe('golden: public API', () => {
  it('reference (headroom + autoscale) passes', () => {
    expectPasses(runScorecard(publicApiReference, publicApi))
  })
  it('naive (fixed small fleet) fails the burst', () => {
    const card = runScorecard(publicApiNaive, publicApi)
    expect(card.pass).toBe(false)
    const queryFails = card.results.some(
      (r) => !r.pass && (r.slo.kind === 'latency' || r.slo.kind === 'availability') && r.slo.classId === 'query',
    )
    expect(queryFails).toBe(true)
  })
})

describe('golden: search autocomplete', () => {
  it('reference (prefix cache) passes', () => {
    expectPasses(runScorecard(searchReference, searchAutocomplete))
  })
  it('naive (raw index) fails suggest latency, attributed to the index', () => {
    const card = runScorecard(searchNaive, searchAutocomplete)
    expect(card.pass).toBe(false)
    const latency = card.results.find((r) => r.slo.kind === 'latency' && r.slo.pct === 99)!
    expect(latency.pass).toBe(false)
    expect(latency.attribution ?? '').toContain('Search index')
  })
})

describe('golden: chat fan-out', () => {
  it('reference (headroom for half-fleet loss) passes', () => {
    expectPasses(runScorecard(chatReference, chatFanout))
  })
  it('naive (steady-state sizing) drops connections in the storm', () => {
    const card = runScorecard(chatNaive, chatFanout)
    expect(card.pass).toBe(false)
    const connectAvail = card.results.find((r) => r.slo.kind === 'availability' && r.slo.classId === 'connect')!
    expect(connectAvail.pass).toBe(false)
  })
})
