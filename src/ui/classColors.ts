/**
 * Line colors for traffic classes (the "transit line" palette). Assigned by
 * the class's position in the problem's requestClasses list, so colors are
 * deterministic across sessions. Tuned to stay legible on the prussian sheet.
 */
export const CLASS_LINE_COLORS = ['#6fd0ff', '#ffb84d', '#c9a2f5', '#8fe3c0', '#f5a2c0', '#e8d98a'] as const

/** Neutral ink for edges whose class mix can't be shown (0 or 3+ classes). */
export const EDGE_INK = 'var(--edge)'

export function classColor(classId: string, allClassIds: string[]): string {
  const i = allClassIds.indexOf(classId)
  if (i === -1) return EDGE_INK
  return CLASS_LINE_COLORS[i % CLASS_LINE_COLORS.length] as string
}
