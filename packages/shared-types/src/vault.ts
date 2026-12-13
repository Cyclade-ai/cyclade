/**
 * Politique d'épinglage d'origine des secrets (TOFU anti-phishing, pur).
 */

export interface SecretRef {
  dataset: string;
  field: string;
}

export const secretKey = (ref: SecretRef): string => `${ref.dataset}.${ref.field}`;

export interface PinStore {
  getPins(ref: SecretRef): string[];
  addPin(ref: SecretRef, origin: string): void;
}

export interface VaultHooks {
  onFirstUse?(ref: SecretRef, origin: string, priorPins: string[]): Promise<'allow' | 'deny'>;
}

export type VaultDecision = { ok: true; pinned: boolean } | { ok: false; reason: string };

export function originOf(pageUrl: string): string | null {
  try {
    const u = new URL(pageUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

export class SecretVault {
  constructor(
    private pins: PinStore,
    private hooks: VaultHooks = {},
  ) {}

  async authorize(ref: SecretRef, pageUrl: string): Promise<VaultDecision> {
    const origin = originOf(pageUrl);
    if (!origin) {
      return {
        ok: false,
        reason: `un secret ne peut pas être saisi sur « ${pageUrl || '(page inconnue)'} » (origine non-web ou invalide)`,
      };
    }
    const pinned = this.pins.getPins(ref);
    if (pinned.includes(origin)) return { ok: true, pinned: false };

    if (pinned.length === 0) {
      const decision = (await this.hooks.onFirstUse?.(ref, origin, pinned)) ?? 'allow';
      if (decision === 'deny') {
        return { ok: false, reason: `utilisation de ${secretKey(ref)} sur ${origin} refusée par l'humain` };
      }
      this.pins.addPin(ref, origin);
      return { ok: true, pinned: true };
    }

    const decision = await this.hooks.onFirstUse?.(ref, origin, pinned);
    if (decision === 'allow') {
      this.pins.addPin(ref, origin);
      return { ok: true, pinned: true };
    }
    return {
      ok: false,
      reason:
        `secret ${secretKey(ref)} épinglé à ${pinned.join(', ')} — utilisation sur ${origin} REFUSÉE ` +
        `(anti-phishing : si ce nouveau site est légitime, l'humain doit approuver l'ajout d'origine)`,
    };
  }
}
