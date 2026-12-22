export function valueMatches(expected: string, actual: string | null, allowFormatting: boolean): boolean {
  if (actual === null) return false;
  if (expected.replace(/\r\n?/g, '\n') === actual.replace(/\r\n?/g, '\n')) return true;
  // Only accept presentation changes to a string of digits. Never fold case or strip decimal signs.
  if (!allowFormatting || !/^\+?\d{2,}$/.test(expected)) return false;
  const formatted = actual.trim().replace(/^\p{Sc}|\p{Sc}$/gu, '').trim();
  if (!/^\+?[\d ()\u00a0\u202f-]+$/.test(formatted) || /(^-|-$)/.test(formatted)) return false;
  return formatted.replace(/[ ()\u00a0\u202f-]/g, '') === expected;
}
