/** Dot-path helpers for reading/writing nested param objects immutably. */

export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[part]
  }
  return cur
}

export function setPath<T>(obj: T, path: string, value: unknown): T {
  const parts = path.split('.')
  const clone = { ...(obj as Record<string, unknown>) }
  let cur = clone
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]!
    cur[key] = { ...((cur[key] as Record<string, unknown>) ?? {}) }
    cur = cur[key] as Record<string, unknown>
  }
  cur[parts[parts.length - 1]!] = value
  return clone as T
}
