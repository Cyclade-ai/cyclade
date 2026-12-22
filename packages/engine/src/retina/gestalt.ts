/**
 * COUCHE 1B — RECONSTRUCTION GESTALT 2D & EXTRACTION DE GRAPHE SPATIAL.
 *
 * Thin facade over `gestalt-types.ts` and `gestalt/{cards,graph-build,tensors}.ts`.
 */

export {
  PHYSICS_FEAT_DIM,
  TEXT_EMBED_DIM,
  DOC_STRUCT_FEAT_DIM,
  LAYOUT_EXTRA_FEAT_DIM,
  CONTEXT_EXTRA_FEAT_DIM,
  NODE_FEAT_DIM,
  EDGE_FEAT_DIM,
  TypeArete,
  type AreteSpatiale,
  type RoleRegion2D,
  type Region2D,
  type GroupeGestalt,
  type LiaisonVisuelle,
  type CarteVisuelle,
  type GrapheGestalt,
  type TenseursGraphe,
} from "./gestalt-types";
export { construireGrapheGestalt } from "./gestalt/graph-build";
export { miniEmbeddingTexte, extraireTenseursGraphe } from "./gestalt/tensors";
