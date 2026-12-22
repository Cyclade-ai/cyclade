import { isInformationalRegion } from '../brain/control-changes';
import type { CycladeNode, CycladeWorld } from '../brain/world';

export interface TraceTransitionMetrics {
  openedOverlay: boolean;
  revealedNodesCount: number;
  unlockedControl: boolean;
  noOp: boolean;
  wasBlockingOverlay: boolean;
  targetInOverlay: boolean;
  validationErrorAppeared: boolean;
}

/** Computes deterministic causal transition telemetry (`before -> after`) for `.webmcp` trace compilation. */
export function computeTraceTransition(
  before: CycladeWorld,
  after: CycladeWorld,
  targetNode?: CycladeNode,
  clientErrorTriggered = false,
): TraceTransitionMetrics {
  const countOverlayNodes = (w: CycladeWorld, interactiveOnly = false): number => {
    let c = 0;
    for (const n of w.nodes) {
      if (n.atom.occluded || n.atom.opticallyInvisible) continue;
      // Never count transient validation alerts (`role="alert"` / `ALERT_ERROR`) as opening a new overlay!
      if (n.atom.roleAttr === 'alert' || n.role40 === 'ALERT_ERROR') continue;
      if (interactiveOnly && !n.interactive) continue;
      if (n.atom.zPlane >= 1 || n.region8 === 'OVERLAY' || n.region8 === 'POPOVER') {
        c++;
      }
    }
    return c;
  };
  const countValidationSignals = (w: CycladeWorld): number => {
    let c = 0;
    for (const n of w.nodes) {
      if (n.atom.occluded || n.atom.opticallyInvisible) continue;
      if (
        n.atom.invalid ||
        (!isInformationalRegion(n) &&
          ((n.role40 === 'ALERT_ERROR' && n.roleConf >= 0.45) || n.atom.roleAttr === 'alert' || n.guard.isInvalid))
      ) {
        c++;
      }
    }
    return c;
  };
  const beforeOverlayCount = countOverlayNodes(before);
  const afterOverlayCount = countOverlayNodes(after);
  const beforeInteractiveOverlay = countOverlayNodes(before, true);
  const afterInteractiveOverlay = countOverlayNodes(after, true);

  const revealed = new Set(after.controlChanges?.filter((c) => c.kind === 'FIELD_REVEALED').map((c) => c.nodeIdx));
  let revealedNodesCount = revealed.size;
  let unlockedControl = after.controlChanges?.some((c) => c.kind === 'STATE_UNLOCKED') ?? false;
  let deltaErrorAppeared =
    after.controlChanges?.some((c) => c.kind === 'ERROR_APPEARED' || c.kind === 'ERROR_CHANGED') ?? false;
  if (after.temporalMode) {
    for (const n of after.nodes) {
      if (n.atom.occluded || n.atom.opticallyInvisible) continue;
      if (n.delta8 === 'NODE_REVEALED' && n.deltaConf >= 0.45 && !revealed.has(n.idx)) revealedNodesCount++;
      if (n.delta8 === 'STATE_UNLOCKED' && n.deltaConf >= 0.50 && !n.atom.disabled) unlockedControl = true;
      if (
        n.delta8 === 'ERROR_APPEARED' &&
        n.deltaConf >= 0.45 &&
        !isInformationalRegion(n) &&
        (!n.validationChecked || n.guard.isInvalid)
      ) {
        deltaErrorAppeared = true;
      }
    }
  } else {
    const beforeVis = before.nodes.filter((n) => !n.atom.occluded && !n.atom.opticallyInvisible).length;
    const afterVis = after.nodes.filter((n) => !n.atom.occluded && !n.atom.opticallyInvisible).length;
    revealedNodesCount = Math.max(revealedNodesCount, afterVis - beforeVis);
  }
  const validationErrorAppeared =
    Boolean(clientErrorTriggered) || deltaErrorAppeared || countValidationSignals(after) > countValidationSignals(before);
  const openedOverlay =
    (!before.blockingOverlay && after.blockingOverlay) ||
    (afterOverlayCount > beforeOverlayCount &&
      !(validationErrorAppeared && before.blockingOverlay && afterInteractiveOverlay <= beforeInteractiveOverlay));

  return {
    openedOverlay,
    revealedNodesCount,
    unlockedControl,
    noOp: after.noOpAction,
    wasBlockingOverlay: before.blockingOverlay,
    targetInOverlay: Boolean(
      targetNode &&
        (targetNode.atom.zPlane >= 1 || targetNode.region8 === 'OVERLAY' || targetNode.region8 === 'POPOVER'),
    ),
    validationErrorAppeared,
  };
}
