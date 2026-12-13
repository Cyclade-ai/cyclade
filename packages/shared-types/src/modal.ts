/**
 * Classification causale pure des modales (media passif, formulaire, critique, autre).
 */

import type { RichNode } from './node';

export interface DiagnosticModale {
  genre: 'media_passif' | 'formulaire' | 'critique' | 'autre';
  titre: string;
  nbChamps: number;
  nbImages: number;
  estCritique: boolean;
  boutonFermer: RichNode | null;
}

const MODALE_CRITIQUE_RE = /\b(payer|payment|checkout|paiement|carte bancaire|mot de passe|password|connexion|se connecter|sign\s*in|log\s*in|2fa|otp|vérification|verification|confirmer|confirm|supprimer|delete|commander|acheter|buy|cookie|consent|confidentialit[ée]|privacy)\b/i;
const MODALE_MEDIA_RE = /\b(photo|photos|galerie|gallery|image|images|lightbox|carousel|carrousel|aperçu|apercu|preview|zoom|vue|chambre|room\s*details|details|offre|promo)\b/i;
const BOUTON_FERMER_MODALE_RE = /^(fermer|close|×|✕|✖|x|dismiss|fermer la fenêtre|fermer la modale|fermer la galerie|close modal|close dialog|close gallery|retour|back)$/i;

const nomDe = (n: RichNode): string => String(n.name ?? '').trim().replace(/\s+/g, ' ');

export function classifierModale(dlg: RichNode): DiagnosticModale {
  let nbChamps = 0;
  let nbImages = 0;
  let estCritique = dlg.role === 'alertdialog';
  let boutonFermer: RichNode | null = null;
  const textes: string[] = [];

  const titre = nomDe(dlg).slice(0, 64);
  if (titre) textes.push(titre);

  const walk = (n: RichNode): void => {
    const r = (n.role ?? '').toLowerCase();
    const t = nomDe(n);
    if (t && textes.length < 40) textes.push(t);
    if (
      n.affordances?.typeText === true ||
      /^(textbox|searchbox|combobox|listbox|checkbox|radio|switch|spinbutton|slider)$/i.test(r) ||
      n.inputType === 'file' ||
      n.inputType === 'password'
    ) {
      nbChamps += 1;
      if (n.inputType === 'password') estCritique = true;
    }
    if (r === 'img' || r === 'image' || r === 'figure') nbImages += 1;
    const estPerceptible =
      n.perceivable === 'visible' ||
      n.perceivable === 'offscreen' ||
      n.perceivable === 'covered' ||
      n.perceivable === 'proxied';
    if ((r === 'button' || r === 'link' || n.affordances?.click) && estPerceptible) {
      if (t && MODALE_CRITIQUE_RE.test(t) && !BOUTON_FERMER_MODALE_RE.test(t)) estCritique = true;
      if (!boutonFermer && t && BOUTON_FERMER_MODALE_RE.test(t) && !n.href) {
        boutonFermer = n;
      } else if (!boutonFermer && !t && n.hint && /close|fermer|dismiss/i.test(n.hint) && !n.href) {
        boutonFermer = n;
      }
    }
    for (const c of n.children ?? []) walk(c);
  };
  walk(dlg);

  const tout = textes.join(' ');
  if (MODALE_CRITIQUE_RE.test(tout)) estCritique = true;

  let genre: DiagnosticModale['genre'] = 'autre';
  if (estCritique) genre = 'critique';
  else if (nbChamps > 0) genre = 'formulaire';
  else if (nbImages >= 1 || MODALE_MEDIA_RE.test(tout) || boutonFermer != null) genre = 'media_passif';

  return { genre, titre, nbChamps, nbImages, estCritique, boutonFermer };
}
