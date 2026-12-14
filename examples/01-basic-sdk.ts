/**
 * Example 1: Basic `@cyclade/engine` SDK Usage ("Code-on-CDP")
 *
 * Demonstrates launching headless Chromium over raw CDP, projecting a live webpage
 * into compact `Cyclade-1D` via local CPU `Cyclade-1`, running visible-text `find()`,
 * and attaching a host-enforced Hardware Commit Gate callback.
 *
 * Run: `npx tsx examples/01-basic-sdk.ts`
 */

import { CycladeBrowser, CommitGateError } from '@cyclade/engine';

async function main(): Promise<void> {
  const browser = await CycladeBrowser.launch({
    headless: true,
    confirmCommit: false, // Irreversible actions stay locked by default
  });

  try {
    const page = await browser.newPage({
      onCommitGate: async (req) => {
        console.log(
          `[CommitGate] Blocked "${req.target}" on ${req.url} (${req.verdict.reason}) — denying by default`,
        );
        return false;
      },
    });

    const initial = await page.goto('https://example.com');
    console.log(`Scene: ${initial.world.scene12} (${initial.world.inferMs.toFixed(1)} ms CPU)`);
    console.log(initial.view1d.text);

    const primaryTarget = (await page.find('Learn more')).totalMatches > 0 ? 'Learn more' : 'More information';
    const search = await page.find(primaryTarget);
    console.log(`Visible matches for "${primaryTarget}": ${search.totalMatches}`);

    if (search.totalMatches > 0) {
      const next = await page.click(primaryTarget);
      console.log(`Navigated to: ${next.world.url}`);
    }
  } catch (err) {
    if (err instanceof CommitGateError) {
      console.log(`Hardware Commit Gate prevented irreversible action: ${err.message}`);
    } else {
      throw err;
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
