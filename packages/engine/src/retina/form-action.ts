// These pure tests also run in an isolated renderer context before dispatch.
// Keep them self-contained. Only fixed flags leave that context. Never use a
// "read" parameter to override a positive from another source.
// Bit 0 is the native form check. A declaration is evidence for review, even
// if the corresponding library isn't loaded. No URL or attribute value is
// sent to the agent. Preserve simultaneous declarations instead of picking one.
export function declaredWrites(tag: string, attr: (key: string) => string | undefined): number {
  const method = (value: string | undefined) => {
    switch (value?.trim().toUpperCase()) {
      case 'POST': return 2;
      case 'PUT': return 4;
      case 'PATCH': return 8;
      case 'DELETE': return 16;
      default: return 0;
    }
  };
  const has = (key: string) => attr(key) !== undefined || attr('data-' + key) !== undefined;
  return (has('hx-post') ? 2 : 0) | (has('hx-put') ? 4 : 0) |
    (has('hx-patch') ? 8 : 0) | (has('hx-delete') ? 16 : 0) |
    (tag === 'A' ? method(attr('data-turbo-method')) : 0) |
    (tag === 'A' || tag === 'BUTTON' ? method(attr('data-method')) : 0);
}

export function declaredWriteNames(flags: number): string {
  return ['POST', 'PUT', 'PATCH', 'DELETE'].filter((_, i) => flags & (2 << i)).join('/');
}

export function writeParameter(name: string, value: string): boolean {
  if (/^_method$/i.test(name)) return /^(?:delete|put|patch)$/i.test(value);
  return /^(?:_?action|intent|operation|op|task|handler|command)$/i.test(name) &&
    /^(?:delete|destroy|purge|erase|remove|revoke|terminate|deactivate|unsubscribe|pay|charge|refund|transfer|withdraw|publish|deploy|save|update|grant|approve|invite|archive|suspend|checkout|order|place[-_]order|submit[-_]order|confirm[-_](?:order|payment|transfer|deletion))(?:[-_](?:selected|all|items|users|records|orders|address|account|profile))?$/i.test(value);
}

export function sensitiveFormRoute(
  form: Record<string, string>,
  button: Record<string, string>,
  documentUrl: string,
  baseUrl: string,
  parameter: typeof writeParameter,
  hasDefaultSave = false,
): boolean {
  if ((button.formmethod ?? form.method ?? '').toLowerCase() !== 'post') return false;
  if (parameter(button.name ?? '', button.value ?? '')) return true;
  const action = button.formaction ?? form.action;
  const route = /(?:^|\/)(?:checkout|delete|destroy|purge|erase|revoke|terminate|deactivate|unsubscribe|pay|payment|payments|charge|refund|transfer|withdraw|publish|deploy|place[-_]order|submit[-_]order|confirm[-_](?:order|payment|transfer|deletion))(?:[-_](?:all|selected|account|users?|items?|records?|data|files?|messages?))?(?:\/|$)/i;
  const endpoint = /\/(?:save|change|update|grant|approve|invite|submit|order)(?:[-_](?:all|selected|account|address|profile|email|password|settings|order|payment))?\/?$/i;
  // Editors can also have previews and lookups. Combine the record route
  // with the activated control, independently of its translated caption.
  const savesRecord = /^_?(?:create|add[-_]?another|continue[-_]editing|save(?:[-_]?(?:changes|and[-_]?(?:continue|add[-_]?another)))?)$/i.test(button.name ?? '');
  // Multipart editors may use an unnamed primary submitter. Ignore controls
  // with a separate action and respect the selected encoding override.
  const multipartSubmit = !button.name && button.formaction === undefined &&
    button.type?.toLowerCase() === 'submit' && Boolean(button.value?.trim()) &&
    (button.formenctype ?? form.enctype)?.toLowerCase() === 'multipart/form-data';
  // Some editors offer both "save" and "save and continue editing".
  // A standalone continuation is also common in multi-step wizards.
  const savesAndContinues = hasDefaultSave && button.name === '_continue' && button.formaction === undefined;
  const creation = /\/(?:add|new|create)\/?$/i;
  const editor = /\/edit(?:\/[^/]+)?\/?$/i;
  const cancellation = /\/(?:subscriptions?|orders?|reservations?|bookings?|payments?|transfers?|appointments?|contracts?)(?:\/[^/]+)?\/cancel\/?$/i;
  const sensitivePath = (path: string) => route.test(path) || endpoint.test(path) ||
    cancellation.test(path) || (savesAndContinues && creation.test(path)) ||
    ((savesRecord || multipartSubmit) && (creation.test(path) || editor.test(path)));
  try {
    // An empty action targets the document, even in the presence of <base>.
    const url = action ? new URL(action, baseUrl || documentUrl) : new URL(documentUrl);
    for (const [key, value] of url.searchParams) if (parameter(key, value)) return true;
    return sensitivePath(url.pathname) || (url.pathname.includes('%') && sensitivePath(decodeURIComponent(url.pathname)));
  } catch {
    return false;
  }
}
