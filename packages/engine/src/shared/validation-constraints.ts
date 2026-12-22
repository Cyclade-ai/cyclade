/** Native HTML Constraint Validation API flags shared across Retina live probes and Brain control change tracking. */
export const CONSTRAINTS = [
  'valueMissing',
  'badInput',
  'typeMismatch',
  'patternMismatch',
  'rangeUnderflow',
  'rangeOverflow',
  'stepMismatch',
  'tooShort',
  'tooLong',
  'customError',
] as const;

export type ValidationIssue = (typeof CONSTRAINTS)[number] | 'ariaInvalid';

/** Keep untrusted probe strings out of the view and MCP metadata. */
export function nativeConstraint(value: unknown): ValidationIssue | undefined {
  return CONSTRAINTS.find((code) => code === value);
}
