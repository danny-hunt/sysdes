import { describe, expect, it } from 'vitest'
import { compileGraph } from '../../src/engine/graph'
import { edge, graph, serviceNode, sourceNode } from '../helpers'

describe('compileGraph', () => {
  it('topo-sorts a valid chain sources-first', () => {
    const g = graph([serviceNode('b'), sourceNode('a'), serviceNode('c')], [edge('a', 'b'), edge('b', 'c')])
    const { compiled, issues } = compileGraph(g)
    expect(issues.filter((i) => i.severity === 'error')).toHaveLength(0)
    expect(compiled?.topoOrder).toEqual(['a', 'b', 'c'])
  })

  it('rejects cycles with a helpful message', () => {
    const g = graph(
      [sourceNode('s'), serviceNode('a'), serviceNode('b')],
      [edge('s', 'a'), edge('a', 'b'), edge('b', 'a')],
    )
    const { compiled, issues } = compileGraph(g)
    expect(compiled).toBeUndefined()
    expect(issues.some((i) => i.message.includes('cycle'))).toBe(true)
  })

  it('rejects edges to missing nodes and self-loops', () => {
    const g = graph([sourceNode('s'), serviceNode('a')], [edge('s', 'a'), edge('a', 'ghost'), edge('a', 'a')])
    const { issues } = compileGraph(g)
    expect(issues.some((i) => i.message.includes('missing node'))).toBe(true)
    expect(issues.some((i) => i.message.includes('self-loop'))).toBe(true)
  })

  it('warns on orphan nodes and errors on sources with in-edges', () => {
    const g = graph([sourceNode('s'), serviceNode('a'), serviceNode('lonely')], [edge('s', 'a')])
    const { issues } = compileGraph(g)
    expect(issues.some((i) => i.severity === 'warning' && i.nodeId === 'lonely')).toBe(true)

    const g2 = graph([sourceNode('s'), serviceNode('a')], [edge('s', 'a'), edge('a', 's')])
    // a->s makes s have an in-edge AND creates a cycle; the in-edge error fires first.
    const r2 = compileGraph(g2)
    expect(r2.issues.some((i) => i.severity === 'error')).toBe(true)
  })
})
