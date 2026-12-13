/**
 * Example 2: Multi-Account Isolated `CycladeContext` Sessions, Policy & Anti-SSRF
 *
 * Demonstrates running two isolated browser contexts (separate cookies, storage state,
 * and download directories), attaching an `onBeforeAction` host policy guard, and
 * verifying origin-strict Anti-SSRF protection against private/metadata endpoints.
 *
 * Run: `npx tsx examples/02-multi-account-contexts.ts`
 */

import { ActionPolicyError, CycladeBrowser, SsrfBlockedError } from '@cyclade/engine';

async function main(): Promise<void> {
  const browser = await CycladeBrowser.launch({
    headless: true,
    allowLocalhost: false, // Strict SSRF guard (blocks 127.0.0.1, RFC-1918, 169.254.169.254)
    confirmCommit: false,
  });

  try {
    const tenantA = await browser.newContext();
    const tenantB = await browser.newContext();

    try {
      const pageA = await tenantA.newPage({
        onBeforeAction: (req) => {
          // Example enterprise policy: restrict Tenant A to read-only navigation on example.com
          if (req.action === 'type') {
            return 'deny';
          }
          return 'allow';
        },
      });
      const pageB = await tenantB.newPage();

      await pageA.goto('https://example.com');
      await pageB.goto('https://example.org');

      // Context cookies & storage state are strictly isolated per tenant
      const stateA = await tenantA.storageState();
      const stateB = await tenantB.storageState();
      console.log(`Tenant A (${tenantA.id}): ${stateA.cookies.length} cookies, url=${pageA.world?.url}`);
      console.log(`Tenant B (${tenantB.id}): ${stateB.cookies.length} cookies, url=${pageB.world?.url}`);

      // Anti-SSRF blocks cloud metadata & localhost endpoints automatically
      try {
        await pageA.goto('http://169.254.169.254/latest/meta-data/');
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          console.log(`[SSRF Guard] Blocked safely: ${err.reason}`);
        } else {
          throw err;
        }
      }
    } catch (err) {
      if (err instanceof ActionPolicyError) {
        console.log(`[Policy Guard] Action denied: ${err.message}`);
      } else {
        throw err;
      }
    } finally {
      await tenantA.close();
      await tenantB.close();
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
