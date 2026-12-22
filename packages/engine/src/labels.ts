export { foldLabel, normalizeLabel } from './shared/text-norm';

/** A longer identifier (INV-100) must not satisfy a shorter one (INV-10). */
export function matchesNumbers(wanted: string, actual: string): boolean {
  const numbers = wanted.match(/\p{N}+/gu);
  if (!numbers) return true;
  const found = actual.match(/\p{N}+/gu);
  return !!found && numbers.length === found.length && numbers.every((n, i) => n === found[i]);
}

/** One-time sign-in codes are often text or tel inputs rather than password fields. */
export function isOneTimeCode(label: string, autocomplete?: string): boolean {
  if (/(?:^|\s)one-time-code(?:\s|$)/i.test(autocomplete ?? '')) return true;
  return /\b(?:[ts]?otp|2fa|mfa|(?:one[ -]time|verification|authentication|authenticator|login|security|sign[ -]in)[ -](?:code|password|pin)|code (?:de (?:vérification|verification|sécurité|connexion)|d['’]authentification|à usage unique))\b/iu.test(label);
}
