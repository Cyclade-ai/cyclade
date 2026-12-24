import type { CycladeNode, CycladeWorld } from '../brain/world';
import { needsLook } from '../commit-gate/action-reviews';
import { TargetNotFoundError } from './errors';
import { assertSameRowLive } from './node-resolver';
import type { PageRuntimeHost } from './page-host';

const find = (world: CycladeWorld, { atom: a }: CycladeNode) =>
  world.nodes.find((n) =>
    n.atom.backendId === a.backendId && n.atom.frameId === a.frameId && n.atom.frameSessionId === a.frameSessionId);

/**
 * An icon button without any name below the fold has no evidence of what it
 * does until it is painted. Scroll to `subject` (the control that would be
 * activated) and return the same `node` in a view that includes its pixels.
 */
export async function lookBeforeActing(
  host: PageRuntimeHost,
  world: CycladeWorld,
  node: CycladeNode,
  subject: CycladeNode = node,
): Promise<{ world: CycladeWorld; node: CycladeNode }> {
  if (!needsLook(subject)) return { world, node };
  await host.cdp.callOnNode(subject.atom.backendId, `function() {
    this.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  }`, subject.atom.frameSessionId ?? null).catch(() => null);
  const seen = (await host.observe()).world;
  const same = find(seen, node);
  if (!same || !find(seen, subject)) {
    throw new TargetNotFoundError(`@${node.idx}`, 'the control changed while scrolling to it');
  }
  await assertSameRowLive(host.cdp, node);
  return { world: seen, node: same };
}
