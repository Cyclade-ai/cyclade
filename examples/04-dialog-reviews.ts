/**
 * Generate reviews.json from the application's own translations.
 * Run pnpm exec tsx examples/04-dialog-reviews.ts > reviews.json
 */
import * as path from 'node:path';
import { defineActionReviews, type ActionReview } from '@cyclade/engine';

type Catalog = Readonly<Record<string, string>>;
type Command = { heading: string; buttons: readonly string[] };

// Use trusted build inputs. Keep each translated button with its own heading.
// Only static strings are supported. Validate the entire file before use.
export function dialogReviews(
  origin: string,
  catalogs: readonly Catalog[],
  commands: readonly Command[],
): readonly ActionReview[] {
  const rules: ActionReview[] = [];
  for (const catalog of catalogs) {
    function text(id: string): string {
      const value = catalog[id];
      if (!Object.hasOwn(catalog, id) || typeof value !== 'string' || /[{}<>]|%[sd]/.test(value)) {
        throw new Error('Missing or dynamic translation for ' + id);
      }
      return value;
    }
    for (const command of commands) {
      rules.push({ origin, dialogHeading: text(command.heading), labels: command.buttons.map(text) });
    }
  }
  return defineActionReviews(rules);
}

const isDirectRun =
  typeof require === 'function' && typeof module !== 'undefined'
    ? require.main === module
    : Boolean(process.argv[1] && /^04-dialog-reviews\.[cm]?[jt]s$/i.test(path.basename(process.argv[1])));

if (isDirectRun) {
  const rules = dialogReviews(
    'https://rota.example',
    [
      { closeWeek: 'Close this week?', accept: 'Proceed' },
      { closeWeek: 'Clôturer la semaine ?', accept: 'Continuer' },
    ],
    [{ heading: 'closeWeek', buttons: ['accept'] }],
  );
  process.stdout.write(JSON.stringify(rules, null, 2) + '\n');
}
