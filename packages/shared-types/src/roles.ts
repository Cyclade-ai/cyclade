/**
 * Vocabulaire canonique des rôles et détection anti-bot (pur, agnostique au moteur).
 */

const ENGINE_TO_CANONICAL: Record<string, string> = {
  RootWebArea: 'root',
  WebArea: 'root',
  StaticText: 'text',
  InlineTextBox: 'text',
  GenericContainer: 'generic',
  none: 'generic',
  LineBreak: 'br',
  Canvas: 'canvas',
  Date: 'textbox',
  DateTime: 'textbox',
  InputTime: 'textbox',
  image: 'img',
  gridcell: 'cell',
};

export function canonicalRole(engineRole: string): string {
  return ENGINE_TO_CANONICAL[engineRole] ?? engineRole;
}

export const isHeadingRole = (r: string): boolean => r === 'heading' || r.startsWith('heading');
export const isTextRole = (r: string): boolean => r === 'text' || r === 'paragraph';
export const isImageRole = (r: string): boolean => r === 'img';

export const LANDMARK_ROLES = [
  'navigation',
  'main',
  'banner',
  'contentinfo',
  'complementary',
  'region',
  'form',
  'search',
] as const;

export const isLandmarkRole = (r: string): boolean => (LANDMARK_ROLES as readonly string[]).includes(r);
export const isDialogRole = (r: string): boolean => r === 'dialog' || r === 'alertdialog';
export const isAlertRole = (r: string): boolean => r === 'alert' || r === 'status';

const CAPTCHA_TEXT_RE = /(je ne suis pas un robot|i'?m not a robot|v[ée]rifier que vous n'[êe]tes pas un robot|que vous n'[êe]tes pas un robot|(?:verify|confirm|make sure) (?:that )?you(?:'re| are) not a (?:ro)?bot|you are not a robot|kein roboter|no eres un robot|non sei un robot|verify you are human|v[ée]rifi\w*\s*(?:que\s+vous\s+[êe]tes\s+)?(?:un\s+)?humain|are you (?:a )?human|checking your browser|vérification de sécurité|just a moment\.\.\.|unusual traffic|traffic inhabituel|attention required|complete the (?:security )?check|resolve the captcha|human challenge|press (?:and|&) hold|appuyez et maintenez|appuyez longuement|maintenez (?:pour|le bouton)|hold to confirm|confirm(?:er|ez) que vous êtes (?:un )?humain|press the button|verify (?:you'?re )?(?:a )?human|security challenge|défi de sécurité)/i;
const CAPTCHA_HOST_RE = /(\/cdn-cgi\/challenge-platform|challenges\.cloudflare\.com|\/recaptcha\/(?:api2|enterprise)|hcaptcha\.com|newassets\.hcaptcha|\/turnstile\/|arkoselabs|funcaptcha|geetest|perimeterx\.net|px-cloud|captcha-delivery|datadome|human-?challenge|\/_sec\/cp_challenge)/i;
const CAPTCHA_SOLVE_RE = /(s[ée]lectionnez? (?:toutes? )?les? images?|select all images|cliquez sur (?:toutes? )?les? images?|click (?:on )?(?:all|each) (?:the )?images?|choose all|(?:cases?|images?|carr[ée]s?|tuiles?|vignettes?) contenant (?:un|une|des|le|la)|(?:squares?|images?|tiles?|boxes|pictures?) containing an?|saisissez? les? caract[èe]res|enter the characters|tapez? le texte|type the text|recopiez|r[ée][ée]crivez|faites glisser (?:la )?pi[èe]ce|faites glisser vers la (?:droite|gauche)|slide (?:right|to the right)|v[ée]rification (?:visuelle|audio)|(?:visual|audio) (?:verification|challenge)|entendre \d+ chiffres|drag the (?:puzzle )?piece|glissez? le curseur jusqu|slide to (?:fit|complete)|compl[ée]tez? le puzzle|complete the puzzle|r[ée]solvez|solve the|quelle est la somme|what is \d+ ?[+\-x*] ?\d+|rotate the|tournez? l'image|pivotez)/i;

export type CaptchaKind = 'click' | 'solve';

export function captchaKind(texts: string[]): CaptchaKind {
  for (const t of texts) if (CAPTCHA_SOLVE_RE.test(t)) return 'solve';
  return 'click';
}

export function captchaSignal(texts: string[], urls: string[]): string | null {
  for (const u of urls) {
    if (CAPTCHA_HOST_RE.test(u)) {
      const m = /(recaptcha|hcaptcha|turnstile|cloudflare|arkose|funcaptcha|geetest|datadome|perimeterx)/i.exec(u);
      return m ? m[1].toLowerCase() : 'anti-bot';
    }
  }
  for (const t of texts) {
    if (CAPTCHA_TEXT_RE.test(t)) return t.trim().replace(/\s+/g, ' ').slice(0, 60);
  }
  return null;
}
