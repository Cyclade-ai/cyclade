import type { ChampPhysique, Rect } from './physics-types';

/** 64 physique 2D + 32 mini-embedding + 8 structure plein-doc + 40 structure/entités + 16 multi-frames/Shadow/scène = 160 dims. */
export const PHYSICS_FEAT_DIM = 64;
export const TEXT_EMBED_DIM = 32;
export const DOC_STRUCT_FEAT_DIM = 8;
export const LAYOUT_EXTRA_FEAT_DIM = 40;
export const CONTEXT_EXTRA_FEAT_DIM = 16;
export const NODE_FEAT_DIM =
  PHYSICS_FEAT_DIM + TEXT_EMBED_DIM + DOC_STRUCT_FEAT_DIM + LAYOUT_EXTRA_FEAT_DIM + CONTEXT_EXTRA_FEAT_DIM;
export const EDGE_FEAT_DIM = 24;

export enum TypeArete {
  NORTH = 0,
  SOUTH = 1,
  WEST = 2,
  EAST = 3,
  SAME_ROW = 4,
  SAME_COL = 5,
  SAME_BOX = 6,
  VISUAL_HEAD = 7,
  REPEATS = 8,
  Z_COVERS = 9,
  MEDIA_OF_ENTITY = 10,
  IN_PROSE_BLOCK = 11,
}

export interface AreteSpatiale {
  src: number; // indice dans ChampPhysique.atomes
  dst: number; // indice dans ChampPhysique.atomes
  type: TypeArete;
  /** Distance horizontale normalisée (cx_dst - cx_src) / vw, bornée [-1, 1]. */
  dx: number;
  /** Distance verticale normalisée (cy_dst - cy_src) / vh, bornée [-1, 1]. */
  dy: number;
}

export type RoleRegion2D =
  | 'OVERLAY'
  | 'POPOVER'
  | 'TOP_BAR'
  | 'LEFT_RAIL'
  | 'MAIN_STAGE'
  | 'RIGHT_RAIL'
  | 'BOTTOM_BAR'
  | 'PANEL';

export interface Region2D {
  id: number;
  zPlane: number;
  role: RoleRegion2D;
  rect: Rect; // boîte englobante en coordonnées document
  vpRect: Rect; // boîte en coordonnées viewport
  atomes: number[]; // indices dans ChampPhysique.atomes
  /** Nombre d'atomes interactifs dans cette région. */
  interactifs: number;
  /** Titre visuel le plus saillant de la région, s'il existe. */
  titre: string;
}

/** Groupe visuel Gestalt (ex. un titre de filtre qui coiffe une pile d'options sans ARIA). */
export interface GroupeGestalt {
  headerIdx: number; // indice de l'atome titre (-1 si implicite)
  titre: string;
  membres: number[]; // indices des atomes membres (options, champs, liens)
  rect: Rect;
  zPlane: number;
  genre: 'filtres' | 'formulaire' | 'navigation' | 'section';
}

/** Liaison visuelle pure label ↔ contrôle ou erreur ↔ contrôle. */
export interface LiaisonVisuelle {
  sourceIdx: number; // texte (label ou erreur rouge)
  cibleIdx: number; // contrôle (input, select, checkbox, radio, bouton)
  kind: 'label' | 'erreur';
  score: number; // [0..1] confiance géométrique/chromatique
}

/** Carte visuelle répétée (produit, annonce, trajet, hôtel, résultat). */
export interface CarteVisuelle {
  boiteIdx: number; // indice dans ChampPhysique.boites (-1 si regroupement sans boîte)
  rect: Rect;
  atomes: number[];
  titreIdx: number; // atome titre / lien principal (-1 si absent)
  prixIdx: number; // atome prix courant non barré (-1 si absent)
  ancienPrixIdx: number; // atome prix barré (-1 si absent)
  actionIdx: number; // bouton d'action principal de la carte (-1 si absent)
  /** Indice de l'image photo/hero appariée 1-à-1 à cette carte (-1 si absente). */
  imageIdx?: number;
  /** URL source de l'image vérifiée appariée à cette carte (`''` si absente). */
  imgSrc?: string;
  href: string;
}

export interface GrapheGestalt {
  /** Number of nodes whose cardinal/axis neighbor search was reused this pass. */
  reusedNeighborRows?: number;
  champ: ChampPhysique;
  aretes: AreteSpatiale[];
  regions: Region2D[];
  groupes: GroupeGestalt[];
  liaisons: LiaisonVisuelle[];
  cartes: CarteVisuelle[];
  /** Nombre d'instances répétées auquel appartient chaque atome (0 si unique). */
  repeatCount: Int16Array;
  dureeMs: number;
}

/** Tenseurs plats prêts pour le Nerf Optique (PyTorch OU inférence TS locale). */
export interface TenseursGraphe {
  numNodes: number;
  numEdges: number;
  /** [numNodes * 160] (64 physique visuelle + 32 mini-embedding texte + 64 structure/contexte) */
  nodeFeatures: Float32Array;
  /** [numEdges] indices sources */
  edgeSrc: Int32Array;
  /** [numEdges] indices cibles */
  edgeDst: Int32Array;
  /** [numEdges * 24] */
  edgeFeatures: Float32Array;
}
