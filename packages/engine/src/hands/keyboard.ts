import type { CdpSession } from '@cyclade/cdp-core';

const KEY_CODES: Record<string, number> = {
  Enter: 13,
  Escape: 27,
  Tab: 9,
  Backspace: 8,
  Delete: 46,
  ArrowDown: 40,
  ArrowUp: 38,
  ArrowLeft: 37,
  ArrowRight: 39,
  Space: 32,
  PageDown: 34,
  PageUp: 33,
  Home: 36,
  End: 35,
};

const KEY_ALIASES: Record<string, string> = {
  esc: 'Escape',
  escape: 'Escape',
  return: 'Enter',
  enter: 'Enter',
  numpadenter: 'Enter',
  del: 'Delete',
  delete: 'Delete',
  backspace: 'Backspace',
  tab: 'Tab',
  space: 'Space',
  spacebar: 'Space',
  up: 'ArrowUp',
  arrowup: 'ArrowUp',
  down: 'ArrowDown',
  arrowdown: 'ArrowDown',
  left: 'ArrowLeft',
  arrowleft: 'ArrowLeft',
  right: 'ArrowRight',
  arrowright: 'ArrowRight',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  home: 'Home',
  end: 'End',
};

const PUNCT_KEY_INFO: Record<string, { code: string; vk: number }> = {
  '/': { code: 'Slash', vk: 191 },
  '?': { code: 'Slash', vk: 191 },
  '.': { code: 'Period', vk: 190 },
  ',': { code: 'Comma', vk: 188 },
  '-': { code: 'Minus', vk: 189 },
  _: { code: 'Minus', vk: 189 },
  '=': { code: 'Equal', vk: 187 },
  '+': { code: 'Equal', vk: 187 },
  ';': { code: 'Semicolon', vk: 186 },
  ':': { code: 'Semicolon', vk: 186 },
  '[': { code: 'BracketLeft', vk: 219 },
  ']': { code: 'BracketRight', vk: 221 },
  '\\': { code: 'Backslash', vk: 220 },
  "'": { code: 'Quote', vk: 222 },
  '`': { code: 'Backquote', vk: 192 },
};

const MODIFIER_BITS: Record<string, number> = {
  alt: 1,
  option: 1,
  control: 2,
  ctrl: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  shift: 8,
};

const EDIT_COMMANDS_BY_KEY: Record<string, string[]> = {
  a: ['selectAll'],
  c: ['copy'],
  v: ['paste'],
  x: ['cut'],
  z: ['undo'],
};

export interface CanonicalKey {
  readonly mainKey: string;
  readonly modifiers: number;
  readonly isEnter: boolean;
  readonly isSpace: boolean;
  readonly isEscape: boolean;
}

/** Single-source canonical key parser shared by `performPress`, `executePress`, and `.webmcp` replay.
 *  Prevents Commit Gate bypasses via aliases (`spacebar`, `return`, `NumpadEnter`, `""`, `"Shift + Enter"`, `"Ctrl + Enter"`). */
export function canonicalizeKey(key: string): CanonicalKey {
  const raw = key === ' ' ? 'Space' : String(key ?? 'Enter').trim() || 'Enter';
  let modifiers = 0;
  let mainKey = raw;
  if (raw.includes('+') && raw.length > 1) {
    const parts = raw.split('+').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      mainKey = parts[parts.length - 1];
      for (let i = 0; i < parts.length - 1; i++) {
        modifiers |= MODIFIER_BITS[parts[i].toLowerCase()] ?? 0;
      }
    }
  }
  const canonical = KEY_ALIASES[mainKey.toLowerCase()];
  if (canonical) mainKey = canonical;
  return {
    mainKey,
    modifiers,
    isEnter: mainKey === 'Enter',
    isSpace: mainKey === 'Space' || mainKey === ' ',
    isEscape: mainKey === 'Escape',
  };
}

/** Dispatches a keyboard press (including modifier combos & edit commands) to main frame OR an OOPIF session. */
export async function performPress(
  cdp: CdpSession,
  key: string,
  sessionId?: string | null,
): Promise<void> {
  const { mainKey, modifiers } = canonicalizeKey(key);
  const lowMain = mainKey.toLowerCase();
  let codeNum = KEY_CODES[mainKey] ?? 0;
  let codeName = mainKey;
  if (!codeNum && mainKey.length === 1) {
    const upper = mainKey.toUpperCase();
    const cc = upper.charCodeAt(0);
    if (cc >= 65 && cc <= 90) {
      codeNum = cc;
      codeName = `Key${upper}`;
    } else if (cc >= 48 && cc <= 57) {
      codeNum = cc;
      codeName = `Digit${upper}`;
    } else if (mainKey === ' ') {
      codeNum = 32;
      codeName = 'Space';
    } else if (PUNCT_KEY_INFO[mainKey]) {
      codeNum = PUNCT_KEY_INFO[mainKey].vk;
      codeName = PUNCT_KEY_INFO[mainKey].code;
    }
  }
  const hasCtrlOrMeta = (modifiers & (2 | 4)) !== 0;
  const hasAlt = (modifiers & 1) !== 0;
  const commands = hasCtrlOrMeta && !hasAlt ? EDIT_COMMANDS_BY_KEY[lowMain] : undefined;
  const text =
    !hasCtrlOrMeta && !hasAlt
      ? mainKey === 'Enter'
        ? '\r'
        : mainKey === 'Space' || mainKey === ' '
          ? ' '
          : mainKey.length === 1
            ? mainKey
            : undefined
      : undefined;
  const sendKey = (params: Record<string, unknown>) =>
    sessionId
      ? cdp.sendTo(sessionId, 'Input.dispatchKeyEvent', params).catch(() => null)
      : cdp.send('Input.dispatchKeyEvent', params).catch(() => null);
  await sendKey({
    type: text ? 'keyDown' : 'rawKeyDown',
    key: mainKey === 'Space' ? ' ' : mainKey,
    code: codeName,
    modifiers,
    windowsVirtualKeyCode: codeNum,
    nativeVirtualKeyCode: codeNum,
    ...(text ? { text, unmodifiedText: text } : {}),
    ...(commands ? { commands } : {}),
  });
  await sendKey({
    type: 'keyUp',
    key: mainKey === 'Space' ? ' ' : mainKey,
    code: codeName,
    modifiers,
    windowsVirtualKeyCode: codeNum,
    nativeVirtualKeyCode: codeNum,
  });
}
