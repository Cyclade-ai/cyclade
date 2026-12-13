/**
 * Suivi d'état des requêtes applicatives en vol (détection de silence post-réponse).
 */

export interface Vol {
  done?: boolean;
  error: string | null;
  at?: number;
  respAt?: number;
  dataAt?: number;
}

export const AGE_MAX_MS = 8_000;
export const SILENCE_MS = 400;

export function encoreEnVol(e: Vol, maintenant: number): boolean {
  if (e.done === true || e.error !== null) return false;
  if (maintenant - (e.at ?? 0) >= AGE_MAX_MS) return false;
  if (e.respAt != null && maintenant - Math.max(e.respAt, e.dataAt ?? 0) > SILENCE_MS) return false;
  return true;
}

export function fluxEnCours(e: Vol, maintenant: number): boolean {
  if (!encoreEnVol(e, maintenant)) return false;
  if (e.respAt == null) return true;
  return e.dataAt != null && maintenant - e.respAt > SILENCE_MS && maintenant - e.dataAt <= SILENCE_MS;
}
