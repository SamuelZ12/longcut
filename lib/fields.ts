// Optional JSON fields from providers, older saved analyses and API responses.
export function stringValue(value: unknown) {
  return typeof value === 'string' ? value : undefined;
}

export function trimmed(value: unknown) {
  return stringValue(value)?.trim() ?? '';
}

export function dateValue(value: unknown) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : undefined;
}

export function listOrEmpty<T>(value: T[] | null | undefined): T[];
export function listOrEmpty(value: unknown): unknown[];
export function listOrEmpty(value: unknown) {
  return Array.isArray(value) ? value : [];
}

export function questionList(value: unknown[] | null | undefined) {
  return listOrEmpty(value).map(trimmed).filter(Boolean);
}
