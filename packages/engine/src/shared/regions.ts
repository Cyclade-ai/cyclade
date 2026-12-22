/**
 * Level-0 Region Classification Core.
 *
 * Single source of truth for `isInOverlay` (enforcing `regionConf >= 0.55` on neural
 * `OVERLAY`/`POPOVER` predictions so low-confidence hallucinations never trigger overlay mode)
 * and `isMainContentRegion` / `matchesRegionName`.
 *
 * Strictly acyclic (0 internal imports).
 */

export const OVERLAY_REGION_CONF_THRESHOLD = 0.55;

export interface OverlayRegionLike {
  region8: string;
  regionConf: number;
  atom: { zPlane: number };
}

export interface MainRegionLike {
  region8: string;
  atom: { isMainContent?: boolean };
}

/** True when the node sits on a physical overlay plane (`zPlane >= 1`) or high-confidence neural `OVERLAY`/`POPOVER`. */
export function isInOverlay(node: OverlayRegionLike): boolean {
  return (
    node.atom.zPlane >= 1 ||
    ((node.region8 === 'OVERLAY' || node.region8 === 'POPOVER') &&
      node.regionConf >= OVERLAY_REGION_CONF_THRESHOLD)
  );
}

/** True when the node belongs to the primary main-content stage (excluding top/bottom chrome). */
export function isMainContentRegion(node: MainRegionLike): boolean {
  return (
    node.region8 === 'MAIN_STAGE' ||
    (node.atom.isMainContent === true && node.region8 !== 'TOP_BAR' && node.region8 !== 'BOTTOM_BAR')
  );
}

/** Matches a declarative `.webmcp` region filter (`'MAIN'` / `'MAIN_CONTENT'` alias `MAIN_STAGE` / `<main>`). */
export function matchesRegionName(node: MainRegionLike, region: string): boolean {
  if (region === 'MAIN_CONTENT' || region === 'MAIN') {
    return isMainContentRegion(node);
  }
  return node.region8 === region;
}
