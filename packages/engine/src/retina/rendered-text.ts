import type { AtomeVisuel } from './physics-types';
import { atomFieldView, type RenderedCaptionEvidence } from './evidence-store';

// Presentation only. Never persist an extra copy of a label or use a
// separator as evidence for a read, assertion or action.
export const cellLinkRuns: WeakMap<
  NonNullable<AtomeVisuel['tableCell']>,
  {
    links: number[];
    gaps: string[];
  }
> = new WeakMap();

// Runs in Chromium's isolated world for last-moment checks on a captured
// button or label. innerText omits content assigned from outside a shadow
// root. Follow only the target's rendered slots, never the entire host.
export function renderedControlText(target: HTMLElement): string | null {
  if (!(target.getRootNode() instanceof ShadowRoot) || !target.querySelector('slot')) {
    return target.innerText || '';
  }
  let text = '';
  let remaining = 96;
  const read = (node: Node): boolean => {
    if (--remaining < 0) return false;
    if (node instanceof Text) {
      if (node.length + text.length > 512) return false;
      const range = document.createRange();
      range.selectNodeContents(node);
      if (range.getClientRects().length) text += node.data;
      return true;
    }
    if (!(node instanceof Element)) return true;
    if (node.matches('input,textarea,select,script,style,template')) return true;
    const style = getComputedStyle(node);
    if (
      style.display === 'none' ||
      style.visibility !== 'visible' ||
      style.opacity === '0' ||
      style.contentVisibility === 'hidden'
    ) {
      return true;
    }
    const children =
      node instanceof HTMLSlotElement ? node.assignedNodes({ flatten: true }) : (node.shadowRoot || node).childNodes;
    if (children.length > remaining) return false;
    for (let i = 0; i < children.length; i++) if (!read(children[i])) return false;
    return true;
  };
  return read(target) ? text : null;
}

export const renderKinds = [
  'bold',
  'italic',
  'heading',
  'combobox',
  'option',
  'tab',
  'button',
  'link',
] as const;
export type RenderKind = (typeof renderKinds)[number];

// Private to an observation. Neither a role prediction nor page-supplied
// accessibility text can attest that a caption was painted.
const captions = atomFieldView('renderedCaption');

function kindOf(a: AtomeVisuel): RenderedCaptionEvidence['kind'] | undefined {
  const role = a.roleAttr;
  if (role === 'combobox' || role === 'option' || role === 'tab') return role;
  if (role === 'heading' || /^H[1-6]$/.test(a.tag)) return 'heading';
  if (role === 'button' || (!role && a.tag === 'BUTTON')) return 'button';
  if (role === 'link' || (!role && a.isNativeLink)) return 'link';
  if (
    (a.optique.fontWeight >= 700 || a.optique.italic) &&
    !role &&
    /^(?:B|STRONG|EM|I|SPAN|MARK|P|DIV|SMALL)$/.test(a.tag)
  ) {
    return 'run';
  }
}

// Use the original text run for emphasis. A parent which assembled text
// from several children cannot prove that they all had its computed style.
export function registerCaption(
  a: AtomeVisuel,
  node: number,
  direct: string | undefined,
  children: number[] | undefined,
  eligible: (node: number) => boolean,
): void {
  if (
    !a.inViewport ||
    !a.texte ||
    a.ariaLabelOnly ||
    a.textMasked ||
    a.isEditable ||
    a.isNativeInput ||
    a.isNativeSelect ||
    a.frameDepth ||
    a.isClipped ||
    a.texte.length > 320
  ) {
    return;
  }
  const kind = kindOf(a);
  if (!kind) return;
  if (kind === 'run' && (children?.length || direct?.replace(/\s+/gu, ' ').trim() !== a.texte)) return;
  if (eligible(node)) captions.set(a, { kind, text: a.texte, painted: false });
}

export function needsCaptionAudit(a: AtomeVisuel): boolean {
  return captions.has(a);
}

export function attestCaption(a: AtomeVisuel): void {
  const c = captions.get(a);
  if (c && c.text === a.texte) c.painted = true;
}

export function matchesCaption(a: AtomeVisuel, kind: RenderKind): boolean {
  const c = captions.get(a);
  if (!c?.painted || c.text !== a.texte) return false;
  if (c.kind !== 'run') return c.kind === kind;
  return (kind === 'bold' && a.optique.fontWeight >= 700) || (kind === 'italic' && a.optique.italic);
}
