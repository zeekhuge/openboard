import type { BoardDocument } from '@openboard/shared';

/**
 * Compares two canvas documents by content.
 *
 * Record key order is ignored: re-serialising the same records in a different
 * order is not a change, and live-update frames must only fire when the
 * canvas document actually changed.
 */
export function isSameDocument(left: BoardDocument, right: BoardDocument): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

/**
 * Serialises a JSON value with object keys sorted, so two structurally equal
 * values always produce the same string.
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }

  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([leftKey], [rightKey]) => (leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0),
    );
    const body = entries
      .map(([key, entryValue]) => `${JSON.stringify(key)}:${canonicalJson(entryValue)}`)
      .join(',');
    return `{${body}}`;
  }

  return JSON.stringify(value) ?? 'null';
}
