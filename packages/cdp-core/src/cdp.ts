/**
 * La couche CDP — l'équivalent du `Tab`/`CdpClient` Rust de Cyclade, mais
 * branchée nativement : Electron **est** Chromium, et `webContents.debugger`
 * expose le protocole DevTools in-process (pas de WebSocket, pas de process
 * Chrome séparé, pas de CEF). Une commande = une Promise.
 *
 * Ce qui est porté fidèlement de `cyclade-cdp` :
 * - navigate bloque sur le vrai `document.readyState` + quiet mutationnel
 *   borné (jamais un sleep aveugle) ;
 * - click re-résout le `backendNodeId` frais au dispatch, gardé par
 *   l'occlusion (un nœud recouvert n'est jamais cliqué à l'aveugle) ;
 * - `buttons` vaut 1 pendant l'appui, 0 au relâchement — envoyer 1 au
 *   release empêche Chrome de synthétiser le click (trouvé à la dure) ;
 * - les dialogues JS (`alert`/`confirm`/`prompt`) sont auto-répondus selon
 *   politique pour qu'un renderer bloqué ne deadlock jamais une action ;
 * - console + réseau sont tapés au passage (les preuves techniques d'une page).
 */

import { Buffer } from 'node:buffer';
import type { NodeRef, ContactNodeState } from '@cyclade/shared-types';
import { encoreEnVol, fluxEnCours } from './reseau';
import {
  ElectronCdpTransport,
  isCdpTransport,
  type CdpTransport,
  type ElectronWebContentsLike,
} from './transport';

export type CdpSend = (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

/** Sonde réseau passive du Kernel Web (Couche 3A : JSON/GraphQL/RSC sans monkey-patching). */
export interface CdpNetworkTap {
  onNavigation: () => void;
  onRequest: (requestId: string, url: string, method: string, postData?: string, resourceType?: string) => void;
  onResponse: (requestId: string, status: number, mimeType: string) => void;
  onFinished: (requestId: string) => void;
  onFailed: (requestId: string) => void;
}

export interface DialogRecord {
  dialogType: string;
  message: string;
  accepted: boolean;
  promptText?: string;
}

export type DialogHandler = (info: {
  dialogType: string;
  message: string;
  defaultPrompt?: string;
}) =>
  | boolean
  | { accept: boolean; promptText?: string }
  | Promise<boolean | { accept: boolean; promptText?: string }>;

export interface CookieParam {
  name: string;
  value: string;
  url?: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
  expires?: number;
}

export interface StorageOriginState {
  origin: string;
  localStorage: Array<{ name: string; value: string }>;
  sessionStorage?: Array<{ name: string; value: string }>;
}

/** Instantané portable (JSON chiffrable par n'importe quel Vault / KMS / BDD externe) d'une session authentifiée. */
export interface StorageState {
  cookies: CookieParam[];
  origins: StorageOriginState[];
}

export type RouteMatcher = string | RegExp | ((url: string, method: string) => boolean);

export interface InterceptedRequest {
  readonly requestId: string;
  readonly url: string;
  readonly method: string;
  readonly resourceType: string;
  readonly headers: Record<string, string>;
  readonly postData?: string;
  fulfill(response: {
    status?: number;
    contentType?: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array;
  }): Promise<void>;
  continue(overrides?: {
    url?: string;
    method?: string;
    headers?: Record<string, string>;
    postData?: string;
  }): Promise<void>;
  abort(
    reason?: 'Failed' | 'Aborted' | 'TimedOut' | 'AccessDenied' | 'ConnectionRefused' | 'BlockedByClient',
  ): Promise<void>;
}

export type NavigationGuard = (info: {
  url: string;
  resourceType: string;
  method: string;
  isRedirect: boolean;
  isMainFrame: boolean;
}) => void | Promise<void>;

export type RouteHandler = (req: InterceptedRequest) => void | Promise<void>;

export interface CdpSessionEventMap {
  console: ConsoleEntry;
  pageerror: { message: string; url?: string; line?: number };
  request: NetEntry;
  response: NetEntry;
  requestfailed: NetEntry;
  dialog: DialogRecord;
  download: DownloadRecord;
  navigation: { url: string; hard: boolean };
  filechooser: { backendNodeId?: number; mode?: string };
  crash: { reason: string };
  close: void;
}

export interface NetEntry {
  requestId: string;
  method: string;
  url: string;
  resourceType: string;
  status: number | null;
  error: string | null;
  /** Content-Type de la réponse (mimeType) — pour reconnaître un PDF affiché
   * dont l'URL ne finit pas par .pdf (arXiv /pdf/xxxx, viewer natif Chrome). */
  mime?: string;
  /** Départ de la requête (epoch ms) — pour le calcul « en vol ». */
  at?: number;
  /** En-têtes de réponse reçus (epoch ms), et dernier morceau de corps reçu.
   * Une réponse arrivée dont plus rien ne coule n'est plus « en vol », même
   * si le navigateur ne la déclare jamais finie (voir inflightAppRequests). */
  respAt?: number;
  dataAt?: number;
  /** Corps ENTIÈREMENT reçu (Network.loadingFinished). Une réponse chunked/SSE
   * a son `status` dès les en-têtes mais streame son corps longtemps après —
   * « en vol » se juge sur la FIN du corps, pas sur les en-têtes. */
  done?: boolean;
}

export interface ConsoleEntry {
  level: string;
  text: string;
  url?: string;
  line?: number;
}

export interface DownloadRecord {
  filename: string;
  path: string;
  bytes: number;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
  mime: string;
  at: number;
  /** Le site d'où vient le fichier (le domaine, rien de plus). */
  site?: string;
  /** Posé par Cyclade (un fichier préparé qu'on enregistre, un export), pas venu du web. */
  fromCyclade?: boolean;
  /** Le fichier préparé dont c'est l'enregistrement. */
  livrable?: string;
}

export interface TabEvent {
  url: string;
  parentUrl: string;
  blocked: boolean;
  at: number;
  /** L'onglet Cyclade qui a ADOPTÉ la fenêtre (absent si refusée). */
  tabId?: number;
  /** Ouvert en arrière-plan (l'IA agissait : elle reste sur sa page). */
  enFond?: boolean;
}

export type Perceivable =
  | 'visible'
  | 'displayNone'
  | 'visibilityHidden'
  | 'opacity0'
  /** Contrôle natif rendu invisible MAIS posé à l'écran : la page dessine
   *  sa propre case au même endroit (Turnstile, toggles stylés). L'humain le
   *  perçoit et le clique — donc nous aussi. */
  | 'proxied'
  | 'ariaHidden'
  | 'inert'
  | 'offscreen'
  | 'covered';

const NAV_TIMEOUT_MS = 20_000;

/** Plafond COURT des sondes de changement vers un OOPIF (lecture pure,
 * tolérante à l'échec) : une iframe vivante répond en millisecondes ; si elle
 * n'a pas répondu en 2,5 s elle est wedgée, on la traite comme muette et on
 * avance — au lieu d'attendre le plafond dur de 15 s des vraies actions. */
const OOPIF_PROBE_MS = 2_500;

/** Arme (une fois par document) un compteur de réactions : mutations DOM +
 * scroll + resize. Les mutations de NOTRE curseur injecté (#__cyclade_cursor__)
 * sont ignorées — sinon chaque clic « réagit » par notre propre feedback
 * visuel. Idempotent (`if (!window.__cycladeME)`). Utilisé identiquement dans le
 * frame principal ET dans chaque OOPIF (leurs compteurs sont ensuite sommés). */
const CHANGE_WATCH_EXPR =
  `(() => { if (!window.__cycladeME) { window.__cycladeME = 1;` +
  ` const ours = (t) => { const qc = document.getElementById('__cyclade_cursor__'); return qc && (t === qc || qc.contains(t)); };` +
  ` try { new MutationObserver((muts) => { for (const m of muts) { if (!ours(m.target)) { window.__cycladeME++; return; } } }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true }); } catch (e) {}` +
  ` try { addEventListener('scroll', () => { window.__cycladeME++; }, { capture: true, passive: true }); } catch (e) {}` +
  ` try { addEventListener('resize', () => { window.__cycladeME++; }, { passive: true }); } catch (e) {} }` +
  ` return window.__cycladeME; })()`;
/** Après `interactive` (DOM parseable), on laisse une COURTE fenêtre à
 * `complete` pour finir proprement — mais on ne s'y accroche JAMAIS : sur un
 * site à pubs/trackers, `complete` (= toutes les sous-ressources chargées)
 * n'arrive jamais. Passé ce délai, le quiet mutationnel tranche. */
const NAV_COMPLETE_GRACE_MS = 3_000;

/**
 * Prédicat de hit-test partagé (injecté dans les fonctions in-page ci-dessous,
 * `h` = l'élément touché par `elementFromPoint`, `this` = le nœud ciblé) : le
 * point touche VRAIMENT la cible si `elementFromPoint` renvoie la cible
 * elle-même, un DESCENDANT (un `<span>` dans un bouton), ou — seul cas
 * légitime d'ANCÊTRE — un `<label>` qui l'enveloppe (natif : cliquer le label
 * active l'input/bouton qu'il enveloppe). Un ancêtre QUELCONQUE (une simple
 * `<div>` conteneur, ex. un panneau scrollable) ne suffit PAS : cliquer un
 * conteneur générique n'active pas un bouton descendant. Un prédicat trop
 * large ici disait « ok » pour un point qui, dans le vrai navigateur, ne
 * touche RIEN de cliquable — calibré par `CYCLADE_SELFTEST=precision` : un
 * bouton en bord de liste scrollable ratait sa cible une fois sur douze tant
 * que ce prédicat acceptait n'importe quel ancêtre.
 */
const HIT_OK =
  "(h===this||this.contains(h)||(h.tagName==='LABEL'&&h.contains(this))||" +
  // parenté COMPOSÉE : un hit dans le shadow root d'un descendant/ancêtre reste
  // « le même contrôle » (contains ne traverse pas la frontière shadow)
  "(function(a,b){let n=b;while(n){if(n===a)return true;n=n.parentNode||n.host;}return false;})(this,h))";

/** « Site » d'une URL pour la classification réseau : domaine enregistrable
 * (approximation eTLD+1 — les suffixes composés courants type co.uk sont
 * gérés ; une IP/localhost se compare exacte). '' si URL inexploitable. */
export function siteOf(url: string): string {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
  if (!host) return '';
  if (/^[\d.]+$/.test(host) || host.includes(':')) return host; // IPv4/IPv6 : exact
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const tld = parts[parts.length - 1];
  const sld = parts[parts.length - 2];
  const compound = tld.length === 2 && ['co', 'com', 'net', 'org', 'gov', 'ac', 'edu'].includes(sld);
  return parts.slice(compound ? -3 : -2).join('.');
}

/** Représentation CONCRÈTE d'un `NodeRef` — connue de l'adapter CDP SEUL. Le
 * cœur (registre de session) ne voit qu'un `NodeRef` opaque : il ne peut pas
 * lire `backendNodeId`/`sessionId` (c'est le but du pas 2 de l'extraction). */
interface CdpHandle {
  backendId: number;
  sessionId: string | null;
}
const _h = (ref: NodeRef): CdpHandle => ref as unknown as CdpHandle;

/** Frappe un handle opaque depuis l'identité CDP — utilisé par la fusion (qui
 * est côté adapter) au moment où elle construit un nœud. */
/** Erreur d'un clic BLOQUÉ par un élément qui recouvre la cible — porte le
 * backendId du bloqueur pour que la couche session le mappe en id AOM
 * actionnable (fermer/cliquer la modale au lieu de deviner). */
/** Le refus d'un clic sur un contrôle posé hors de la page (voir `horsDeLaPage`). */
export const HORS_DE_LA_PAGE = "ce contrôle est posé HORS de la page (à gauche ou au-dessus de son bord) : aucun défilement ne l'amène et personne ne peut le cliquer — ce n'est pas celui que la page montre. Celui qui fait ce travail est ailleurs";

/** Le refus d'un clic sur un contrôle rangé dans un panneau fermé (voir `panneauFerme`). */
export const PANNEAU_FERME = "ce contrôle est dans un PANNEAU FERMÉ, rangé hors de l'écran (un tiroir de filtres, un menu latéral) : ouvre d'abord le panneau — son bouton est dans la carte de la page (« Filtres », « Menu », « Affiner »…) —, puis reprends ce geste";

export class BlockedClickError extends Error {
  constructor(message: string, readonly blockerBackends: number[]) {
    super(message);
    this.name = 'BlockedClickError';
  }
}

export const mkRef = (backendId: number, sessionId: string | null | undefined): NodeRef =>
  ({ backendId, sessionId: sessionId ?? null }) as unknown as NodeRef;

export class CdpSession {
  /** Transport CDP actif (in-process Electron ou WebSocket Chromium headless pur). */
  readonly transport: CdpTransport;
  private unsubMsg: (() => void) | null = null;
  private unsubDetach: (() => void) | null = null;
  /** Politique dialogues natifs : accepter (défaut, pour exercer le flux)
   * ou refuser (tester la branche « Annuler »). */
  acceptDialogs = true;
  private dialogHandler: DialogHandler | null = null;
  dialogs: DialogRecord[] = [];
  console: ConsoleEntry[] = [];
  network: NetEntry[] = [];
  /** Téléchargements CAPTURÉS (le clic « Exporter » a produit un fichier) —
   * alimenté par le handler will-download côté produit ; l'agent les VOIT via
   * l'outil `downloads` (nom, taille, état, chemin, et le contenu texte pour
   * un CSV/JSON). Survit aux navigations (un download n'appartient pas à une
   * page) — purgé seulement au reset dur de session. */
  downloads: DownloadRecord[] = [];
  private readonly eventListeners = new Map<keyof CdpSessionEventMap, Set<(payload: unknown) => void>>();
  private readonly routes: Array<{ matcher: RouteMatcher; test: (url: string, method: string) => boolean; handler: RouteHandler }> = [];
  private navigationGuard: NavigationGuard | null = null;
  private socketSsrfProtection: { blockedUrlPatterns: string[]; guardScript: string } | null = null;
  private socketGuardScriptId: string | null = null;
  private handleProxyAuth = false;
  private ignoreHttpsErrors = false;
  private fetchEnabled = false;
  private fetchMode: 'off' | 'auth' | 'doc' | 'all' = 'off';
  private closeEmitted = false;
  private readonly consumedDownloads = new WeakSet<DownloadRecord>();
  private readonly pendingStorageOrigins = new Map<string, StorageOriginState>();
  private storageHydrationScriptId: string | null = null;
  /** Last HTTP status observed on main-frame document responses (cleared before new navigation). */
  lastMainDocStatus: number | null = null;
  /** Ouvertures d'ONGLET/POPUP interceptées (window.open / target=_blank) —
   * routées dans LA vue (politique mono-onglet, confinement AOM), mais rendues
   * VISIBLES à l'agent : il comprend qu'un onglet s'est « ouvert », d'où il
   * venait (parentUrl), et peut y revenir. Survit aux navigations. */
  tabEvents: TabEvent[] = [];
  /** Index requestId → entrée réseau, pour une mise à jour O(1) au lieu d'un
   * `find` linéaire par événement (un SPA bavard = des milliers de requêtes →
   * O(n²) à l'ingestion). Miroir du tableau `network`, purgé avec lui. */
  private netById = new Map<string, NetEntry>();

  /** Compteur de navigations du frame principal (pleine page ET SPA/pushState).
   * C'est LE signal fiable qu'un clic a navigué — comparer des URLs string ne
   * voit pas un re-render de même URL, et personne ne mettait `url` à jour. */
  navEpoch = 0;
  /** Compteur des navigations PLEINE PAGE seulement (document remplacé) —
   * c'est là que les backendNodeIds meurent et que le registre d'ids se vide. */
  hardNavEpoch = 0;
  /** Dernière URL connue du frame principal (mise à jour par les événements). */
  lastUrl = '';
  /** L'id du frame PRINCIPAL (stable pour ce webContents) — pour distinguer une
   * navigation SPA de LA PAGE d'un pushState d'iframe (qui ne change pas où on est). */
  private mainFrameId: string | null = null;

  /**
   * Échelle d'affichage active (le `scale` posé par `Emulation.
   * setDeviceMetricsOverride`) — 1 en mode libre. TOUTE notre géométrie
   * (`getBoundingClientRect`, `getContentQuads`) est mesurée dans l'espace
   * CSS du device ÉMULÉ, AVANT mise à l'échelle. Mais `Input.
   * dispatchMouseEvent` place le point dans l'espace AFFICHÉ, APRÈS mise à
   * l'échelle — sans conversion, un point à distance `d` de l'origine dérive
   * de `d × (1/scale − 1)` : invisible à scale=1 (mode libre), mais un clic
   * sur trois rate sa cible dès qu'un écran émulé réduit l'affichage (calibré
   * et PROUVÉ empiriquement par `CYCLADE_SELFTEST=precision` — dx/dy mesurés
   * collaient exactement à cette formule). `setInputScale` est appelé par
   * `applyDeviceMetrics`/`clearDeviceMetrics` (emulation.ts) — jamais à
   * oublier séparément, c'est baké dans le même geste qui pose l'échelle. */
  private inputScale = 1;
  setInputScale(scale: number): void {
    this.inputScale = scale > 0 && Number.isFinite(scale) ? scale : 1;
  }

  /** Sonde réseau passive du Kernel Web (Couche 3A : JSON/GraphQL/RSC sans monkey-patching). */
  private networkTap: CdpNetworkTap | null = null;
  setNetworkTap(tap: CdpNetworkTap | null): void {
    this.networkTap = tap;
  }

  constructor(target: CdpTransport | ElectronWebContentsLike) {
    this.transport = isCdpTransport(target) ? target : new ElectronCdpTransport(target);
  }

  /** LE point de passage unique pour tout évènement souris positionné —
   * convertit (x,y) de l'espace device (celui de notre géométrie) vers
   * l'espace affiché (celui qu'attend CDP) avant d'envoyer. Jamais appeler
   * `Input.dispatchMouseEvent` directement : un site oublié = un clic qui
   * dérive silencieusement dès qu'un device est émulé. */
  dispatchMouse(type: string, x: number, y: number, extra: Record<string, unknown> = {}): Promise<unknown> {
    return this.send('Input.dispatchMouseEvent', { type, x: x * this.inputScale, y: y * this.inputScale, ...extra });
  }

  /** Sessions des iframes cross-origine (OOPIF) attachées automatiquement :
   * sessionId → frameId. Sans ça, le contenu d'un iframe cross-origine est
   * invisible (il n'apparaît même pas dans le frame tree de la page). */
  private oopif = new Map<string, string>();

  /** Runtime a-t-il été demandé (outil `console`) ? Off par défaut = furtif
   * (Runtime.enable est le signal anti-bot n°1). Voir ensureRuntime(). */
  private runtimeWanted = false;
  get runtimeIsWanted(): boolean { return this.runtimeWanted; }

  /** Le debugger s'est détaché (DevTools ouverts sur la cible, crash de la
   * page…) — mémorisé pour ré-attacher au prochain send au lieu de mourir. */
  private detached = false;

  attach(): void {
    if (!this.transport.isAttached()) this.transport.attach('1.3');
    this.detached = false;
    this.unsubMsg?.();
    this.unsubDetach?.();
    this.unsubMsg = this.transport.onMessage((method, params, sessionId) => {
      this.onEvent(method, params, sessionId);
    });
    this.unsubDetach = this.transport.onDetach((raison) => {
      if (process.env.CYCLADE_DEBUG_CDP) {
        console.log(`[cdp ${String(Date.now() % 1_000_000).padStart(6, '0')}] DÉTACHÉ (${raison})`);
      }
      this.detached = true;
      this.vivante = false;
      this.oopif.clear();
      const orphelines = [...this.enVol];
      this.enVol.clear();
      for (const lacher of orphelines) lacher();
      if (!this.closeEmitted) {
        this.closeEmitted = true;
        this.emit('close', undefined);
      }
    });
  }

  /** Les commandes CDP en attente de réponse sur la cible principale (voir `attach`). */
  private readonly enVol = new Set<() => void>();

  // ── LA PAGE RÉPOND-ELLE ? ────────────────────────────────────────────────
  // Mesuré le 30/11, trace horodatée à l'appui : la première recherche d'une
  // tâche prenait 35 s au lieu de 4. La page d'un onglet NEUF (rien de chargé
  // encore) ne répond à aucune commande — Chromium les garde en file jusqu'à
  // sa première navigation. Or, avant de naviguer, on la LISAIT (l'arbre, pour
  // savoir ce qui change) puis on y armait une veille : deux commandes, 15 s
  // d'attente chacune, sur une page qui n'avait rien à dire. Une page FIGÉE
  // (script en boucle) coûtait pareil : 15 s par commande, l'une après l'autre.
  //
  // On ne présume donc plus qu'une page répond : tant qu'elle ne l'a pas fait
  // (onglet neuf, ré-attache, commande restée sans réponse), une SONDE d'une
  // seconde passe d'abord. Muette : la commande est refusée tout de suite, et
  // celles des 600 ms suivantes aussi — on ne refait pas la queue. Naviguer,
  // recharger, fermer un dialogue ne dépendent pas d'elle : ils partent
  // toujours (c'est le navigateur qui les exécute, pas la page).
  private vivante = false;
  private muetteDepuis = 0;
  private sonde: Promise<boolean> | null = null;
  private static readonly SANS_SONDE = /^(Page\.(navigate|reload|stopLoading|bringToFront|handleJavaScriptDialog|close)|Target\.|Browser\.)/;

  private repond(): Promise<boolean> {
    if (this.vivante) return Promise.resolve(true);
    // UNE PAGE QUI CHARGE n'est pas une page muette. Mesuré le 30/11 (essai
    // Opus) : un onglet tout juste ouvert par `tabs.open`, encore en route, était
    // déclaré muet au bout d'une seconde — le geste suivant échouait, alors
    // qu'il suffisait d'attendre que la page arrive. Tant que le cadre principal
    // charge, on attend sa réponse (15 s au plus : elle vient à l'arrivée de la
    // page) ; une page qui ne charge PAS et se tait 1,5 s est vide ou figée.
    const charge = (): boolean => { try { return !this.gone && this.transport.isLoadingMainFrame(); } catch { return false; } };
    if (!charge() && Date.now() - this.muetteDepuis < 600) return Promise.resolve(false);
    this.sonde ??= new Promise<boolean>((res) => {
      const t0 = Date.now();
      let fini = false;
      let minuteur: NodeJS.Timeout | undefined;
      const finir = (ok: boolean): void => { if (fini) return; fini = true; if (minuteur) clearTimeout(minuteur); res(ok); };
      // Une ERREUR est une réponse (« la cible a navigué ») : seul le silence compte.
      this.transport.sendCommand('Runtime.evaluate', { expression: '1', returnByValue: true }).then(() => finir(true), () => finir(true));
      const guetter = (): void => {
        if (this.gone) return finir(false);
        if (Date.now() - t0 >= (charge() ? 15_000 : 1_500)) {
          if (process.env.CYCLADE_DEBUG_CDP) {
            console.log(`[cdp ${String(Date.now() % 1_000_000).padStart(6, '0')}] page muette (${Date.now() - t0} ms, ${charge() ? 'chargement sans fin' : 'ne charge pas'})`);
          }
          return finir(false);
        }
        minuteur = setTimeout(guetter, 120);
      };
      minuteur = setTimeout(guetter, 120);
    })
      .then((ok) => { if (ok) { this.vivante = true; this.muetteDepuis = 0; } else this.muetteDepuis = Date.now(); return ok; })
      .finally(() => { this.sonde = null; });
    return this.sonde;
  }

  /** L'onglet est FERMÉ (détachement voulu) : plus rien ne doit le réveiller. */
  private closed = false;
  /** Un ré-attachement est en cours : ses propres commandes ne le relancent pas. */
  private reattaching: Promise<void> | null = null;
  /** Vrai dès que l'onglet n'est plus pilotable (fermé par nous, ou détruit). */
  private get gone(): boolean {
    if (this.closed) return true;
    try { return this.transport.isDestroyed(); } catch { return true; }
  }

  /** Abonnement typé aux événements temps réel de la page (QA, télémétrie, audit, observabilité). */
  on<K extends keyof CdpSessionEventMap>(event: K, listener: (payload: CdpSessionEventMap[K]) => void): () => void {
    let set = this.eventListeners.get(event);
    if (!set) {
      set = new Set();
      this.eventListeners.set(event, set);
    }
    const wrapped = listener as (payload: unknown) => void;
    set.add(wrapped);
    return () => { set?.delete(wrapped); };
  }

  private emit<K extends keyof CdpSessionEventMap>(event: K, payload: CdpSessionEventMap[K]): void {
    const set = this.eventListeners.get(event);
    if (!set || set.size === 0) return;
    for (const fn of set) {
      try { fn(payload); } catch { /* un listener externe ne doit jamais casser le flux CDP */ }
    }
  }

  /** Configure la gestion des boîtes JS (`alert` / `confirm` / `prompt`) : `'accept'`, `'dismiss'` ou callback custom. */
  setDialogHandler(handler: 'accept' | 'dismiss' | DialogHandler | null): void {
    if (handler === 'accept') {
      this.acceptDialogs = true;
      this.dialogHandler = null;
    } else if (handler === 'dismiss') {
      this.acceptDialogs = false;
      this.dialogHandler = null;
    } else {
      this.dialogHandler = handler;
    }
  }

  /** Enregistre ou met à jour un téléchargement (alimenté par `HeadlessBrowser` / CDP `Browser.download*`). */
  recordDownload(rec: DownloadRecord): void {
    const idx = this.downloads.findIndex((d) => d.path && rec.path && d.path === rec.path);
    if (idx >= 0) this.downloads[idx] = rec;
    else {
      this.downloads.push(rec);
      if (this.downloads.length > 200) this.downloads.shift();
    }
    if (rec.state === 'completed' || rec.state === 'interrupted' || rec.state === 'cancelled') {
      this.emit('download', rec);
    }
  }

  /** Returns the main top-level frame ID tracked by `Page.frameNavigated` (if known). */
  getMainFrameId(): string | null {
    return this.mainFrameId;
  }

  /** Enables or disables TLS certificate error bypass across the main frame and all attached/future OOPIFs (for self-signed corporate intranet certs). */
  async setIgnoreHTTPSErrors(enabled: boolean): Promise<void> {
    this.ignoreHttpsErrors = Boolean(enabled);
    await this.send('Security.setIgnoreCertificateErrors', { ignore: this.ignoreHttpsErrors }).catch(() => {});
    for (const sid of this.oopif.keys()) {
      void this.sendTo(sid, 'Security.setIgnoreCertificateErrors', { ignore: this.ignoreHttpsErrors }, OOPIF_PROBE_MS).catch(() => {});
    }
  }

  /** Returns whether this session currently bypasses TLS certificate errors. */
  getIgnoreHTTPSErrors(): boolean {
    return this.ignoreHttpsErrors;
  }

  /**
   * Installs CDP-layer `Network.setBlockedURLs` (Tier-0 IMDS + debugger ports) AND a hardened pre-document
   * `WebSocket` / `WebTransport` SSRF guard across the main frame and all existing/future OOPIFs.
   */
  async setSocketSsrfProtection(
    config: { blockedUrlPatterns: string[]; guardScript: string } | null,
  ): Promise<void> {
    this.socketSsrfProtection = config;
    if (this.socketGuardScriptId) {
      const prevId = this.socketGuardScriptId;
      this.socketGuardScriptId = null;
      await this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: prevId }).catch(() => {});
    }
    if (!config) {
      await this.send('Network.setBlockedURLs', { urls: [] }).catch(() => {});
      for (const sid of this.oopif.keys()) {
        void this.sendTo(sid, 'Network.setBlockedURLs', { urls: [] }, OOPIF_PROBE_MS).catch(() => {});
      }
      return;
    }
    const urls = config.blockedUrlPatterns;
    await this.send('Network.enable', {}).catch(() => {});
    await this.send('Network.setBlockedURLs', { urls }).catch(() => {});
    if (config.guardScript) {
      const added = (await this.send('Page.addScriptToEvaluateOnNewDocument', {
        source: config.guardScript,
      }).catch(() => null)) as { identifier?: string } | null;
      if (added?.identifier) this.socketGuardScriptId = added.identifier;
      // Also apply immediately to any already-loaded document (e.g. attachPopup / connectPage).
      await this.send('Runtime.evaluate', { expression: config.guardScript, silent: true }, 1_500).catch(() => {});
    }
    for (const sid of this.oopif.keys()) {
      void this.sendTo(sid, 'Network.enable', {}, OOPIF_PROBE_MS)
        .then(() => this.sendTo(sid, 'Network.setBlockedURLs', { urls }, OOPIF_PROBE_MS))
        .catch(() => {});
      if (config.guardScript) {
        void this.sendTo(sid, 'Page.addScriptToEvaluateOnNewDocument', { source: config.guardScript }, OOPIF_PROBE_MS).catch(() => {});
        void this.sendTo(sid, 'Runtime.evaluate', { expression: config.guardScript, silent: true }, OOPIF_PROBE_MS).catch(() => {});
      }
    }
  }

  /** Attend le prochain téléchargement terminé (QA, export CSV/PDF/factures). */
  waitForDownload(timeoutMs = 15_000): Promise<DownloadRecord> {
    const startedAt = Date.now();
    // Resolve immediately if a download just completed during the triggering click's settle window (eliminates post-click race).
    for (let i = this.downloads.length - 1; i >= 0; i--) {
      const existing = this.downloads[i];
      if (
        existing.state === 'completed' &&
        !this.consumedDownloads.has(existing) &&
        existing.at >= startedAt - 2_500
      ) {
        this.consumedDownloads.add(existing);
        return Promise.resolve(existing);
      }
    }
    return new Promise<DownloadRecord>((resolve, reject) => {
      const timer = setTimeout(() => {
        unsub();
        reject(new Error(`waitForDownload : aucun téléchargement terminé sous ${timeoutMs} ms`));
      }, timeoutMs);
      timer.unref?.();
      const unsub = this.on('download', (dl) => {
        if (dl.at >= startedAt - 2_500 && dl.state === 'completed' && !this.consumedDownloads.has(dl)) {
          this.consumedDownloads.add(dl);
          clearTimeout(timer);
          unsub();
          resolve(dl);
        }
      });
    });
  }

  /** Reconciles CDP `Fetch.enable` / `Fetch.disable` across main frame + attached OOPIFs for `route()`, pre-socket `navigationGuard`, and proxy auth. */
  private async syncFetchInterception(): Promise<void> {
    const desired: 'off' | 'auth' | 'all' =
      this.routes.length > 0 || this.navigationGuard
        ? 'all'
        : this.handleProxyAuth
          ? 'auth'
          : 'off';
    if (desired === 'off') {
      if (this.fetchMode !== 'off') {
        this.fetchMode = 'off';
        this.fetchEnabled = false;
        await this.send('Fetch.disable', {}).catch(() => {});
        for (const sid of this.oopif.keys()) {
          await this.sendTo(sid, 'Fetch.disable', {}, OOPIF_PROBE_MS).catch(() => {});
        }
      }
      return;
    }
    const patterns =
      desired === 'all'
        ? [{ urlPattern: '*', requestStage: 'Request' }]
        : [];
    const fetchParams = {
      patterns,
      ...(this.handleProxyAuth ? { handleAuthRequests: true } : {}),
    };
    const prevMode = this.fetchMode;
    const prevEnabled = this.fetchEnabled;
    this.fetchMode = desired;
    this.fetchEnabled = desired === 'all';
    try {
      await this.send('Fetch.enable', fetchParams);
      for (const sid of this.oopif.keys()) {
        void this.sendTo(sid, 'Fetch.enable', fetchParams, OOPIF_PROBE_MS).catch(() => {});
      }
    } catch (err) {
      this.fetchMode = prevMode;
      this.fetchEnabled = prevEnabled;
      throw err;
    }
  }

  /** Installs a pre-socket Document/redirect navigation guard (blocks SSRF 3xx redirects before TCP connect). */
  async setNavigationGuard(guard: NavigationGuard | null): Promise<void> {
    this.navigationGuard = guard;
    await this.syncFetchInterception().catch(() => {});
  }

  /** Enables proxy-only Fetch authentication alongside any active navigation guard or user routes. */
  async setHandleProxyAuth(enabled: boolean): Promise<void> {
    this.handleProxyAuth = enabled;
    await this.syncFetchInterception().catch(() => {});
  }

  /** Intercepts, mocks, modifies, or blocks network requests (`Fetch.enable` managed automatically). */
  async route(matcher: RouteMatcher, handler: RouteHandler): Promise<() => Promise<void>> {
    const test =
      typeof matcher === 'function'
        ? matcher
        : matcher instanceof RegExp
          ? (u: string) => matcher.test(u)
          : (() => {
              if (!matcher.includes('*')) {
                const sub = matcher.toLowerCase();
                return (u: string) => sub.length > 0 && u.toLowerCase().includes(sub);
              }
              // Linear collapse of repeated '*' (>2) and adjacent '**' segments to prevent polynomial glob backtracking.
              let normalizedGlob = '';
              let starRun = 0;
              for (let gi = 0; gi < matcher.length; gi++) {
                const ch = matcher[gi];
                if (ch === '*') {
                  starRun++;
                  if (starRun <= 2) normalizedGlob += '*';
                } else {
                  starRun = 0;
                  normalizedGlob += ch;
                }
              }
              while (normalizedGlob.includes('**/**')) {
                normalizedGlob = normalizedGlob.split('**/**').join('**');
              }
              const escaped = normalizedGlob
                .replace(/[.+^${}()|[\]\\]/g, '\\$&')
                .replace(/\*\*/g, '\u0000')
                .replace(/\*/g, '[^/]*')
                .replace(/\u0000/g, '.*');
              const re = new RegExp(`^${escaped}$`, 'i');
              return (u: string) => re.test(u) || re.test(u.split('?')[0]);
            })();
    const entry = { matcher, test, handler };
    this.routes.push(entry);
    try {
      await this.syncFetchInterception();
    } catch (err) {
      const idx = this.routes.indexOf(entry);
      if (idx >= 0) this.routes.splice(idx, 1);
      throw err;
    }
    return async () => {
      const idx = this.routes.indexOf(entry);
      if (idx >= 0) this.routes.splice(idx, 1);
      await this.syncFetchInterception().catch(() => {});
    };
  }

  /** Removes a registered route (or all routes when `matcher` is omitted). */
  async unroute(matcher?: RouteMatcher): Promise<void> {
    if (matcher === undefined) {
      this.routes.length = 0;
    } else {
      for (let i = this.routes.length - 1; i >= 0; i--) {
        if (this.routes[i].matcher === matcher) this.routes.splice(i, 1);
      }
    }
    await this.syncFetchInterception().catch(() => {});
  }

  /** Lit tous les cookies du contexte (ou filtrés par URLs). */
  async getCookies(urls?: string[]): Promise<CookieParam[]> {
    const res = (await this.send('Network.getCookies', urls?.length ? { urls } : {})) as {
      cookies?: CookieParam[];
    };
    return Array.isArray(res?.cookies) ? res.cookies : [];
  }

  /** Injecte des cookies dans le contexte navigateur courant. */
  async setCookies(cookies: CookieParam[]): Promise<void> {
    if (!Array.isArray(cookies) || cookies.length === 0) return;
    await this.send('Network.setCookies', { cookies });
  }

  /** Purge tous les cookies du contexte courant. */
  async clearCookies(): Promise<void> {
    await this.send('Network.clearBrowserCookies', {});
  }

  /** Exporte cookies + localStorage + sessionStorage courants en JSON portable (pour Vault / Multi-Account / CI). */
  async exportStorageState(): Promise<StorageState> {
    const cookies = await this.getCookies().catch(() => [] as CookieParam[]);
    const origins: StorageOriginState[] = [];
    const curOriginState = (await this.send('Runtime.evaluate', {
      expression: `(() => {
        try {
          if (!location.origin || location.origin === 'null') return null;
          const ls = [], ss = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k !== null) ls.push({ name: k, value: String(localStorage.getItem(k) ?? '') });
          }
          for (let i = 0; i < sessionStorage.length; i++) {
            const k = sessionStorage.key(i);
            if (k !== null) ss.push({ name: k, value: String(sessionStorage.getItem(k) ?? '') });
          }
          return { origin: location.origin, localStorage: ls, sessionStorage: ss };
        } catch { return null; }
      })()`,
      returnByValue: true,
    }).catch(() => null)) as { result?: { value?: StorageOriginState | null } } | null;
    if (curOriginState?.result?.value?.origin) {
      origins.push(curOriginState.result.value);
    }
    return { cookies, origins };
  }

  private buildStorageHydrationScript(origins: StorageOriginState[]): string {
    const payload = JSON.stringify(origins);
    return `(() => {
      try {
        const list = ${payload};
        const hit = list.find((o) => o && o.origin === location.origin);
        if (!hit) return null;
        if (Array.isArray(hit.localStorage)) {
          for (const kv of hit.localStorage) localStorage.setItem(kv.name, kv.value);
        }
        if (Array.isArray(hit.sessionStorage)) {
          for (const kv of hit.sessionStorage) sessionStorage.setItem(kv.name, kv.value);
        }
        return hit.origin;
      } catch { return null; }
    })();`;
  }

  private async syncStorageHydrationScript(): Promise<void> {
    if (this.storageHydrationScriptId) {
      const prevId = this.storageHydrationScriptId;
      this.storageHydrationScriptId = null;
      await this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: prevId }).catch(() => {});
    }
    if (this.pendingStorageOrigins.size === 0) return;
    const source = this.buildStorageHydrationScript([...this.pendingStorageOrigins.values()]);
    const res = (await this.send('Page.addScriptToEvaluateOnNewDocument', { source }).catch(() => null)) as {
      identifier?: string;
    } | null;
    if (res?.identifier) {
      this.storageHydrationScriptId = res.identifier;
    }
  }

  /** Restaure un instantané `StorageState` (cookies + hydratation one-shot `localStorage`/`sessionStorage` par origine sans écraser les mutations ultérieures). */
  async importStorageState(state: StorageState): Promise<void> {
    if (Array.isArray(state.cookies) && state.cookies.length > 0) {
      await this.setCookies(state.cookies);
    }
    if (Array.isArray(state.origins) && state.origins.length > 0) {
      for (const o of state.origins) {
        if (o && typeof o.origin === 'string' && o.origin) {
          this.pendingStorageOrigins.set(o.origin, o);
        }
      }
      const immediateExpr = this.buildStorageHydrationScript([...this.pendingStorageOrigins.values()]);
      const evalRes = (await this.send('Runtime.evaluate', { expression: immediateExpr, returnByValue: true }).catch(() => null)) as {
        result?: { value?: string | null };
      } | null;
      const hydratedOrigin = typeof evalRes?.result?.value === 'string' ? evalRes.result.value : '';
      if (hydratedOrigin) {
        this.pendingStorageOrigins.delete(hydratedOrigin);
      }
      await this.syncStorageHydrationScript();
    }
  }

  /** Overrides User-Agent / Accept-Language / Platform (strips `;q=` weights so Chromium never double-weights Accept-Language). */
  async setUserAgent(userAgent: string, opts?: { acceptLanguage?: string; platform?: string }): Promise<void> {
    const cleanAcceptLang = opts?.acceptLanguage
      ? opts.acceptLanguage
          .split(',')
          .map((part) => part.split(';')[0].trim())
          .filter(Boolean)
          .join(',')
      : undefined;
    await this.send('Network.setUserAgentOverride', {
      userAgent,
      ...(cleanAcceptLang ? { acceptLanguage: cleanAcceptLang } : {}),
      ...(opts?.platform ? { platform: opts.platform } : {}),
    });
  }

  /** Ajoute des en-têtes HTTP persistants sur toutes les requêtes de cette session (auth, tenant, QA). */
  async setExtraHTTPHeaders(headers: Record<string, string>): Promise<void> {
    await this.send('Network.setExtraHTTPHeaders', { headers });
  }

  /** Émule la géolocalisation, le fuseau horaire ou la locale OS (QA i18n, multi-pays). */
  async setGeolocation(coords: { latitude: number; longitude: number; accuracy?: number } | null): Promise<void> {
    if (!coords) {
      await this.send('Emulation.clearGeolocationOverride', {});
    } else {
      await this.send('Emulation.setGeolocationOverride', {
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy: coords.accuracy ?? 20,
      });
    }
  }

  async setTimezone(timezoneId: string): Promise<void> {
    await this.send('Emulation.setTimezoneOverride', { timezoneId });
  }

  async setLocale(locale: string): Promise<void> {
    await this.send('Emulation.setLocaleOverride', { locale });
  }

  /** Cleanly detaches the CDP session and notifies `'close'` listeners once. */
  detach(): void {
    this.closed = true;
    this.detached = true;
    this.unsubMsg?.();
    this.unsubMsg = null;
    this.unsubDetach?.();
    this.unsubDetach = null;
    try { if (this.transport.isAttached()) this.transport.detach(); } catch { /* already detached */ }
    if (!this.closeEmitted) {
      this.closeEmitted = true;
      this.emit('close', undefined);
    }
  }

  /** Ré-attache après un détachement (et ré-arme les domaines). */
  private async reattach(): Promise<void> {
    if (this.gone) throw new Error('onglet fermé');
    this.transport.attach('1.3');
    this.detached = false;
    await this.enableDomains();
  }

  /** Active tous les domaines que l'AOM et l'évidence lisent, dès la naissance,
   * et l'**auto-attach flatten** : chaque iframe cross-origine (OOPIF) obtient
   * sa propre session, qu'on équipe pareil pour la fusionner dans l'AOM. */
  async enableDomains(): Promise<void> {
    // Runtime N'EST PAS dans la liste par défaut : `Runtime.enable` est le
    // signal anti-bot n°1 (DataDome/Castle exploitent le getter Error.stack que
    // Chrome ne lit QUE si le domaine Runtime est actif). Or nos primitives
    // `Runtime.evaluate`/`callFunctionOn` marchent SANS enable — seul l'outil
    // `console` a besoin des events `consoleAPICalled`. On active donc Runtime
    // À LA DEMANDE (ensureRuntime), pour rester furtif par défaut. Network reste
    // actif : il porte le signal de settle post-action (inflightAppRequests),
    // load-bearing pour la fiabilité, et n'est pas un signal anti-bot.
    // UN ONGLET NEUF NE RÉPOND PAS ENCORE (voir `repond`) : ces réglages lui
    // sont envoyés tels quels — Chromium les garde et les applique à sa
    // première page (vérifié : tous reviennent d'un coup à la navigation). On
    // attend le premier 700 ms ; resté sans réponse, les autres partent sans
    // qu'on les attende. Sur une page vivante (ré-attache), rien ne change.
    let muette = false;
    const poser = async (method: string, params: Record<string, unknown> = {}): Promise<void> => {
      if (this.gone || !this.transport.isAttached()) return;
      let rendu = false;
      const p = this.cdpRace(this.transport.sendCommand(method, params), method)
        // (ce que le NAVIGATEUR exécute lui-même — Target.* — ne dit rien de la page.)
        .then(() => { rendu = true; if (!CdpSession.SANS_SONDE.test(method)) this.vivante = true; }, () => { rendu = true; });
      if (muette) return;
      let poserTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          p,
          new Promise<void>((r) => { poserTimer = setTimeout(r, this.vivante ? 15_000 : 700); poserTimer.unref?.(); }),
        ]);
      } finally {
        if (poserTimer !== undefined) clearTimeout(poserTimer);
      }
      if (!rendu) muette = true;
    };
    await poser('Page.enable');
    await Promise.all([
      poser('DOM.enable'),
      poser('Network.enable'),
      ...(this.runtimeWanted ? [poser('Runtime.enable')] : []),
      // FOCUS ÉMULÉ EN PERMANENCE (mesuré indispensable, le pendant clavier du
      // `wc.focus()` de hoverNode) : Blink n'applique les événements d'ÉDITION
      // (`Input.dispatchKeyEvent`, `Input.insertText` — caret, beforeinput/
      // input, debounce des autocompletes) QUE si la page a le focus. Une vue
      // en arrière-plan (fenêtre non active, ou simplement pas au premier plan
      // — le cas normal d'un navigateur piloté par une IA) reçoit alors une
      // saisie SILENCIEUSEMENT perdue (`type_text` répond « ok » mais le champ
      // reste vide — trouvé en test live du 24/07). `setFocusEmulationEnabled`
      // fait croire à Blink que la page a TOUJOURS le focus, sans voler le
      // focus OS réel (contrairement à `wc.focus()` — inadapté ici : on ne veut
      // pas arracher le focus à l'utilisateur à chaque frappe). C'est ce que
      // fait Puppeteer/Playwright en headless ; ne nécessite pas `Emulation.
      // enable` au préalable.
      poser('Emulation.setFocusEmulationEnabled', { enabled: true }),
      // AUCUN dialogue OS, jamais : le sélecteur de fichiers est intercepté —
      // un clic sur <input type=file> n'ouvre RIEN (l'événement est consigné,
      // et `upload_file` fournit un fichier de test via le moteur).
      poser('Page.setInterceptFileChooserDialog', { enabled: true }),
      poser('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }),
    ]);
  }

  /** Active Runtime À LA DEMANDE (première utilisation de l'outil `console`).
   * Idempotent : une fois demandé, il le reste (et chaque OOPIF futur l'obtient
   * aussi via l'attach). Compromis assumé : la console n'est captée qu'À PARTIR
   * de cet appel — les logs d'avant sont perdus, prix de la furtivité par défaut
   * (Runtime.enable = signal anti-bot). Pour un agent, la console est un outil
   * de diagnostic ponctuel, pas un besoin permanent. */
  async ensureRuntime(): Promise<void> {
    if (this.runtimeWanted) return;
    this.runtimeWanted = true;
    await this.send('Runtime.enable', {}).catch(() => {});
    for (const sid of this.oopif.keys()) this.sendTo(sid, 'Runtime.enable', {}).catch(() => {});
  }

  /** Les sessions d'iframes cross-origine actuellement attachées. */
  oopifSessions(): Array<{ sessionId: string; frameId: string }> {
    return [...this.oopif].map(([sessionId, frameId]) => ({ sessionId, frameId }));
  }

  /** Envoie une commande CDP sur une session précise (iframe OOPIF). */
  sendTo(sessionId: string, method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<unknown> {
    if (this.gone) return Promise.reject(new Error("l'onglet est fermé — plus rien à piloter ici"));
    // MÊME plafond dur que `send` : une session OOPIF wedgée (iframe tierce qui
    // navigue/se détache) ne doit JAMAIS pendre à l'infini (elle gelait le run
    // via le change-watch qui interroge chaque OOPIF). Les sondes de changement
    // (lecture pure, tolérantes à l'échec) passent un plafond COURT (2,5 s).
    return this.cdpRace(this.transport.sendCommand(method, params, sessionId), `${method}@oopif`, timeoutMs);
  }

  /** Surligne un nœud dans la page via l'inspecteur de Chromium — dessiné
   * côté compositeur, zéro pollution du DOM testé. */
  async highlightNode(ref: NodeRef, ms = 700): Promise<void> {
    const backend = _h(ref).backendId;
    await this.send('Overlay.highlightNode', {
      backendNodeId: backend,
      highlightConfig: {
        contentColor: { r: 244, g: 115, b: 75, a: 0.22 },
        borderColor: { r: 244, g: 115, b: 75, a: 0.9 },
      },
    });
    const ht = setTimeout(() => {
      this.send('Overlay.hideHighlight', {}).catch(() => {});
    }, ms);
    ht.unref?.();
  }

  /** Plafond DUR de 15 s sur toute commande CDP — session principale OU OOPIF.
   * Une page/iframe qui fige son thread (boucle JS), ou une session OOPIF
   * wedgée (frame qui navigue/se détache), ne gèle plus le run : l'appel échoue
   * avec un message clair au lieu de ne jamais rendre la main. */
  private cdpRace<T>(p: Promise<T>, label: string, timeoutMs = 15_000, principale = false): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    let lacher: (() => void) | null = null;
    // (CYCLADE_DEBUG_CDP=1 : ce qui a traîné ou échoué, horodaté — c'est cette
    // trace qui a montré, le 30/11, la page d'un onglet neuf rester muette.)
    if (process.env.CYCLADE_DEBUG_CDP) {
      const t0 = Date.now();
      const h = (): string => String(Date.now() % 1_000_000).padStart(6, '0');
      void p.then(() => { const d = Date.now() - t0; if (d > 400) console.log(`[cdp ${h()}] ← ${label} (${d} ms)`); }, (e) => console.log(`[cdp ${h()}] ✗ ${label} (${Date.now() - t0} ms) ${String((e as Error)?.message ?? e).slice(0, 90)}`));
    }
    return Promise.race<T>([
      p,
      // (cible principale seulement : une iframe a sa propre vie.)
      ...(principale ? [new Promise<never>((_, rej) => {
        lacher = () => rej(new Error(`CDP ${label} : délai dépassé — la page a changé de processus pendant la commande (page figée ?)`));
        this.enVol.add(lacher);
      })] : []),
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => {
          if (process.env.CYCLADE_DEBUG_CDP) console.log(`[cdp ${String(Date.now() % 1_000_000).padStart(6, '0')}] timeout: ${label} (${timeoutMs} ms)`);
          rej(new Error(`CDP ${label} timed out after ${Math.round(timeoutMs / 1000)}s (unresponsive page?)`));
        }, timeoutMs);
        timer.unref?.();
      }),
    ]).finally(() => { clearTimeout(timer); if (lacher) this.enVol.delete(lacher); });
  }

  /** Un debugger détaché est ré-attaché d'abord (DevTools ouverts/refermés),
   * puis la commande part sous le plafond `cdpRace`. */
  send: CdpSend = async (method, params = {}, timeoutMs) => {
    // UN ONGLET FERMÉ NE SE RÉVEILLE PAS. Avant ce garde, une commande tardive
    // (un minuteur d'aperçu, une sonde) sur un onglet détruit ré-attachait le
    // débogueur ; `enableDomains` envoyait cinq commandes, chacune échouait,
    // chacune ré-attachait à son tour — une récursion de promesses sans fin,
    // qui affamait la boucle d'événements. Fermer Cyclade avec deux onglets
    // laissait un processus à 100 % de CPU et 4 Go de mémoire (mesuré).
    if (this.gone) throw new Error("l'onglet est fermé — plus rien à piloter ici");
    // Un seul ré-attachement à la fois : les commandes qu'il envoie lui-même
    // (enableDomains) passent sans le relancer.
    if (this.detached && !this.reattaching) {
      this.reattaching = this.reattach().finally(() => { this.reattaching = null; });
      try {
        await this.reattaching;
      } catch {
        throw new Error('moteur CDP détaché (DevTools ouverts sur la page testée ?) — ré-attache impossible');
      }
    }
    const libre = CdpSession.SANS_SONDE.test(method);
    if (!libre && !this.vivante && !(await this.repond())) {
      let vide = false;
      try { const u = this.transport.getURL(); vide = !u || u === 'about:blank'; } catch { /* onglet en cours de fermeture */ }
      throw new Error(vide
        ? `CDP ${method} : l'onglet est VIDE — aucune page n'y est chargée : ouvre-en une (page.goto(url), page.search('…'), page.research('…'))`
        : `CDP ${method} : la page ne répond pas — pas encore chargée, ou figée (page figée ?)`);
    }
    const p = this.cdpRace(this.transport.sendCommand(method, params), method, timeoutMs, true);
    // Ce qui a répondu est vivant ; ce qui a laissé passer son délai ne l'est plus
    // (la suivante sondera avant d'attendre à son tour).
    p.then(() => { if (!libre) this.vivante = true; }, (e) => { if (/délai de \d+ s dépassé/.test(String((e as Error)?.message ?? e))) this.vivante = false; });
    // Une navigation lancée : la page qui arrive est une autre page.
    if (/^Page\.(navigate|reload)$/.test(method)) this.muetteDepuis = 0;
    return p;
  };

  // ---------------- évidence (tap au fil de l'eau) ----------------

  private onEvent(method: string, p: Record<string, unknown>, sessionId?: string): void {
    if (method === 'Target.attachedToTarget') {
      const info = p.targetInfo as { type?: string; targetId?: string } | undefined;
      const sid = p.sessionId as string | undefined;
      if (sid && info?.type === 'iframe' && info.targetId) {
        // Pour un OOPIF, le targetId EST le frameId. On équipe sa session pour
        // lire son DOMSnapshot physique et sa géométrie (zéro AXTree).
        this.oopif.set(sid, info.targetId);
        for (const d of ['Page', 'DOM', 'DOMSnapshot']) {
          this.sendTo(sid, `${d}.enable`, {}).catch(() => {});
        }
        // Runtime seulement si déjà demandé (outil console) — furtif par défaut.
        if (this.runtimeWanted) this.sendTo(sid, 'Runtime.enable', {}).catch(() => {});
        // Même focus émulé que la page principale (voir enableDomains) — sinon
        // taper dans un champ D'IFRAME (login tiers, widget) resterait perdu.
        this.sendTo(sid, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
        this.sendTo(sid, 'Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => {});
        this.sendTo(sid, 'Security.setIgnoreCertificateErrors', { ignore: this.ignoreHttpsErrors }, OOPIF_PROBE_MS).catch(() => {});
        if (this.socketSsrfProtection) {
          const { blockedUrlPatterns, guardScript } = this.socketSsrfProtection;
          this.sendTo(sid, 'Network.enable', {}, OOPIF_PROBE_MS)
            .then(() => this.sendTo(sid, 'Network.setBlockedURLs', { urls: blockedUrlPatterns }, OOPIF_PROBE_MS))
            .catch(() => {});
          if (guardScript) {
            this.sendTo(sid, 'Page.addScriptToEvaluateOnNewDocument', { source: guardScript }, OOPIF_PROBE_MS).catch(() => {});
            this.sendTo(sid, 'Runtime.evaluate', { expression: guardScript, silent: true }, OOPIF_PROBE_MS).catch(() => {});
          }
        }
        if (this.fetchMode !== 'off') {
          this.sendTo(
            sid,
            'Fetch.enable',
            {
              patterns: this.fetchMode === 'all' ? [{ urlPattern: '*', requestStage: 'Request' }] : [],
              ...(this.handleProxyAuth ? { handleAuthRequests: true } : {}),
            },
            OOPIF_PROBE_MS,
          ).catch(() => {});
        }
        this.sendTo(sid, 'Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }).catch(() => {});
      }
      return;
    }
    if (method === 'Target.detachedFromTarget') {
      // L'iframe a navigué/disparu : son target meurt, un éventuel remplaçant
      // arrivera avec un sessionId FRAIS (jamais réutilisé sur la connexion).
      // On marque l'ancienne session comme morte : les ids composites qui la
      // référencent encore échoueront EXPLICITEMENT au dispatch (« le cadre a
      // été remplacé »), jamais en résolvant vers le mauvais frame.
      const sid = p.sessionId as string | undefined;
      if (sid) {
        this.oopif.delete(sid);
        this.oopifOwnerCache.delete(sid);
        if (this.deadOopifSessions.size >= 500) {
          const oldest = this.deadOopifSessions.values().next().value;
          if (oldest !== undefined) this.deadOopifSessions.delete(oldest);
        }
        this.deadOopifSessions.add(sid);
      }
      return;
    }
    if (method === 'Page.screencastFrame' && !sessionId) {
      // FLUX CONTINU de frames rendues (production de démos — hors surface
      // agent, voir startScreencast). ACK OBLIGATOIRE : sans ça Chrome cesse
      // d'émettre de nouvelles frames après la première (le flux se bloque).
      // `p.sessionId` ici est le NUMÉRO DE SÉQUENCE du screencast (CDP surcharge
      // le nom « sessionId » — RIEN À VOIR avec le sessionId de routage OOPIF
      // du paramètre de fonction ci-dessus).
      const frameSeq = p.sessionId;
      const data = typeof p.data === 'string' ? p.data : '';
      if (data && this.onScreencastFrame) {
        try { this.onScreencastFrame(Buffer.from(data, 'base64')); } catch { /* un consommateur en échec ne doit jamais casser le flux CDP */ }
      }
      if (typeof frameSeq === 'number') this.send('Page.screencastFrameAck', { sessionId: frameSeq }).catch(() => {});
      return;
    }
    if (method === 'Page.frameNavigated' && !sessionId) {
      // Frame PRINCIPAL uniquement (pas les iframes) : une vraie navigation.
      const frame = p.frame as { id?: string; parentId?: string; url?: string } | undefined;
      if (frame && !frame.parentId) {
        this.navEpoch += 1;
        this.hardNavEpoch += 1;
        this.lastUrl = frame.url ?? this.lastUrl;
        this.mainFrameId = frame.id ?? this.mainFrameId; // l'identité du frame page
        this.deadOopifSessions.clear(); // le registre d'ids repart de zéro avec la page
        // Disarm one-shot `importStorageState` for this origin once its first document navigation has committed,
        // so live `localStorage`/`sessionStorage` mutations are NEVER overwritten on subsequent navigations/reloads.
        if (this.pendingStorageOrigins.size > 0 && frame.url) {
          try {
            const navOrigin = new URL(frame.url).origin;
            if (this.pendingStorageOrigins.delete(navOrigin)) {
              void this.syncStorageHydrationScript().catch(() => {});
            }
          } catch { /* ignore non-origin URLs like about:blank */ }
        }
        try { this.networkTap?.onNavigation(); } catch { /* non bloquant */ }
        this.emit('navigation', { url: this.lastUrl, hard: true });
      }
      return;
    }
    if (method === 'Page.navigatedWithinDocument' && !sessionId) {
      // Navigation SPA (pushState/replaceState/hash) — même document, autre vue.
      // FRAME PRINCIPAL SEULEMENT : une iframe same-process (widget oauth,
      // tracker) qui fait un pushState écrasait lastUrl → l'observe disait
      // « source=…oauth2callback?error=login_required » alors qu'on n'a jamais
      // quitté la page. L'IA doit TOUJOURS savoir où elle est vraiment.
      const fid = typeof p.frameId === 'string' ? p.frameId : null;
      if (fid && this.mainFrameId && fid !== this.mainFrameId) return;
      this.navEpoch += 1;
      this.lastUrl = typeof p.url === 'string' ? p.url : this.lastUrl;
      this.emit('navigation', { url: this.lastUrl, hard: false });
      return;
    }
    if ((method === 'Inspector.targetCrashed' || method === 'Target.targetDestroyed') && !sessionId) {
      const reason = method === 'Inspector.targetCrashed' ? 'renderer_crashed' : 'target_destroyed';
      this.closed = true;
      for (const abortPending of [...this.enVol]) {
        try { abortPending(); } catch { /* ignore */ }
      }
      this.enVol.clear();
      this.emit('crash', { reason });
      if (!this.closeEmitted) {
        this.closeEmitted = true;
        this.emit('close', undefined);
      }
      return;
    }
    if (method === 'Fetch.requestPaused' && this.fetchEnabled) {
      const sendFetch = (m: string, pr: Record<string, unknown>) =>
        sessionId ? this.sendTo(sessionId, m, pr) : this.send(m, pr);
      const requestId = String(p.requestId ?? '');
      const req = (p.request ?? {}) as { url?: string; method?: string; headers?: Record<string, string>; postData?: string };
      const url = String(req.url ?? '');
      const httpMethod = String(req.method ?? 'GET');
      const resourceType = String(p.resourceType ?? 'Other').toLowerCase();
      const isRedirect = Boolean(p.redirectedRequestId);
      const proceedAfterGuard = () => {
        // LIFO matching so newer QA fault-injection routes override earlier routes cleanly.
        let matched: (typeof this.routes)[number] | undefined;
        for (let i = this.routes.length - 1; i >= 0; i--) {
          try {
            if (this.routes[i].test(url, httpMethod)) {
              matched = this.routes[i];
              break;
            }
          } catch { /* ignore matcher error */ }
        }
        if (!matched) {
          sendFetch('Fetch.continueRequest', { requestId }).catch(() => {});
          return;
        }
        let settled = false;
        const toHeaderArr = (h?: Record<string, string>) =>
          h ? Object.entries(h).map(([name, value]) => ({ name, value: String(value) })) : undefined;
        const fidForRoute = typeof p.frameId === 'string' ? p.frameId : '';
        const isMainFrameForRoute =
          resourceType === 'document' && !sessionId && (!this.mainFrameId || !fidForRoute || fidForRoute === this.mainFrameId);
        const intercepted: InterceptedRequest = {
          requestId,
          url,
          method: httpMethod,
          resourceType,
          headers: req.headers ?? {},
          postData: req.postData,
          fulfill: async (resp) => {
            if (settled) return;
            settled = true;
            const headersMap: Record<string, string> = { ...(resp.headers ?? {}) };
            if (resp.contentType && !Object.keys(headersMap).some((k) => k.toLowerCase() === 'content-type')) {
              headersMap['content-type'] = resp.contentType;
            }
            const rawBuf =
              resp.body instanceof Uint8Array
                ? Buffer.from(resp.body.buffer, resp.body.byteOffset, resp.body.byteLength)
                : Buffer.from(String(resp.body ?? ''), 'utf8');
            await sendFetch('Fetch.fulfillRequest', {
              requestId,
              responseCode: resp.status ?? 200,
              responseHeaders: toHeaderArr(headersMap) ?? [],
              body: rawBuf.toString('base64'),
            }).catch(() => {});
          },
          continue: async (overrides) => {
            if (settled) return;
            settled = true;
            if (overrides?.url && this.navigationGuard) {
              try {
                await this.navigationGuard({
                  url: overrides.url,
                  resourceType,
                  method: overrides.method ?? httpMethod,
                  isRedirect: true,
                  isMainFrame: isMainFrameForRoute,
                });
              } catch (err) {
                await sendFetch('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
                throw err;
              }
            }
            await sendFetch('Fetch.continueRequest', {
              requestId,
              ...(overrides?.url ? { url: overrides.url } : {}),
              ...(overrides?.method ? { method: overrides.method } : {}),
              ...(overrides?.postData !== undefined ? { postData: Buffer.from(overrides.postData, 'utf8').toString('base64') } : {}),
              ...(overrides?.headers ? { headers: toHeaderArr(overrides.headers) } : {}),
            }).catch(() => {});
          },
          abort: async (reason = 'Failed') => {
            if (settled) return;
            settled = true;
            await sendFetch('Fetch.failRequest', { requestId, errorReason: reason }).catch(() => {});
          },
        };
        void Promise.resolve()
          .then(() => matched.handler(intercepted))
          .catch(() => {})
          .finally(() => {
            if (!settled) sendFetch('Fetch.continueRequest', { requestId }).catch(() => {});
          });
      };
      const isHttpLike = /^(?:https?|wss?):/i.test(url);
      if (this.navigationGuard && (resourceType === 'document' || isHttpLike)) {
        const guard = this.navigationGuard;
        const fid = typeof p.frameId === 'string' ? p.frameId : '';
        const isMainFrame = resourceType === 'document' && !sessionId && (!this.mainFrameId || !fid || fid === this.mainFrameId);
        void Promise.resolve()
          .then(() => guard({ url, resourceType, method: httpMethod, isRedirect, isMainFrame }))
          .then(
            () => proceedAfterGuard(),
            () => {
              sendFetch('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
            },
          );
        return;
      }
      proceedAfterGuard();
      return;
    }
    if (method === 'Runtime.consoleAPICalled') {
      const rawLevel = typeof p.type === 'string' ? p.type : 'log';
      const level = rawLevel === 'warning' ? 'Warn' : rawLevel.charAt(0).toUpperCase() + rawLevel.slice(1);
      const args = Array.isArray(p.args) ? (p.args as Array<{ value?: unknown }>) : [];
      const text = args
        .filter((a) => 'value' in a)
        .map((a) => (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)))
        .join(' ');
      const topFrame = (p.stackTrace as { callFrames?: Array<{ url?: string; lineNumber?: number }> } | undefined)?.callFrames?.[0];
      const entry: ConsoleEntry = {
        level,
        text,
        ...(topFrame?.url ? { url: topFrame.url } : {}),
        ...(typeof topFrame?.lineNumber === 'number' ? { line: topFrame.lineNumber + 1 } : {}),
      };
      this.console.push(entry);
      if (this.console.length > 500) this.console.shift();
      this.emit('console', entry);
    } else if (method === 'Runtime.exceptionThrown') {
      const d = (p.exceptionDetails ?? {}) as {
        text?: string;
        exception?: { description?: string; value?: unknown };
        url?: string;
        lineNumber?: number;
      };
      const quoi =
        d.exception?.description ??
        (typeof d.exception?.value === 'string' ? d.exception.value : undefined) ??
        d.text ??
        'exception';
      const premiere = String(quoi).split('\n')[0];
      const ou = d.url ? ` (${d.url}${typeof d.lineNumber === 'number' ? `:${d.lineNumber + 1}` : ''})` : '';
      const entry: ConsoleEntry = {
        level: 'Error',
        text: `${premiere}${ou}`,
        ...(d.url ? { url: d.url } : {}),
        ...(typeof d.lineNumber === 'number' ? { line: d.lineNumber + 1 } : {}),
      };
      this.console.push(entry);
      if (this.console.length > 500) this.console.shift();
      this.emit('console', entry);
      this.emit('pageerror', {
        message: premiere,
        ...(d.url ? { url: d.url } : {}),
        ...(typeof d.lineNumber === 'number' ? { line: d.lineNumber + 1 } : {}),
      });
    } else if (method === 'Network.requestWillBeSent') {
      const req = p.request as { method?: string; url?: string; postData?: string } | undefined;
      const entry: NetEntry = {
        requestId: String(p.requestId ?? ''),
        method: req?.method ?? '',
        url: req?.url ?? '',
        resourceType: typeof p.type === 'string' ? p.type.toLowerCase() : 'other',
        status: null,
        error: null,
        at: Date.now(),
      };
      this.network.push(entry);
      this.netById.set(entry.requestId, entry);
      this.emit('request', entry);
      try { this.networkTap?.onRequest(entry.requestId, entry.url, entry.method, req?.postData, entry.resourceType); } catch { /* non-blocking */ }
      if (this.network.length > 600) {
        const now = Date.now();
        this.network = this.network.filter((e) => {
          const age = now - (e.at ?? 0);
          const keep = e.done === true ? age < 8_000 : age < 60_000;
          if (!keep) this.netById.delete(e.requestId);
          return keep;
        });
        if (this.network.length > 600) {
          const dropped = this.network.splice(0, this.network.length - 400);
          for (const d of dropped) this.netById.delete(d.requestId);
        }
      }
    } else if (method === 'Network.responseReceived') {
      const id = String(p.requestId ?? '');
      const resp = p.response as { status?: number; mimeType?: string } | undefined;
      const rType = typeof p.type === 'string' ? p.type.toLowerCase() : '';
      if (!sessionId && rType === 'document' && typeof resp?.status === 'number') {
        const frameId = typeof p.frameId === 'string' ? p.frameId : '';
        if (!this.mainFrameId || !frameId || frameId === this.mainFrameId) {
          this.lastMainDocStatus = resp.status;
        }
      }
      const e = this.netById.get(id);
      if (e) {
        e.status = resp?.status ?? null;
        e.respAt = Date.now();
        if (typeof resp?.mimeType === 'string') e.mime = resp.mimeType.toLowerCase();
        this.emit('response', e);
      }
      try { this.networkTap?.onResponse(id, resp?.status ?? 0, resp?.mimeType ?? ''); } catch { /* non bloquant */ }
    } else if (method === 'Network.dataReceived') {
      const e = this.netById.get(String(p.requestId ?? ''));
      if (e) e.dataAt = Date.now();
    } else if (method === 'Network.loadingFinished') {
      const id = String(p.requestId ?? '');
      const e = this.netById.get(id);
      if (e) e.done = true;
      try { this.networkTap?.onFinished(id); } catch { /* non bloquant */ }
    } else if (method === 'Network.loadingFailed') {
      const id = String(p.requestId ?? '');
      const e = this.netById.get(id);
      if (e) {
        e.error = typeof p.errorText === 'string' ? p.errorText : 'failed';
        e.done = true;
        this.emit('requestfailed', e);
      }
      try { this.networkTap?.onFailed(id); } catch { /* non bloquant */ }
    } else if (method === 'Page.fileChooserOpened') {
      // Intercepté — aucun dialogue macOS ne s'est ouvert. Consigné pour que
      // l'agent (outil `console`) sache que la page attendait un fichier.
      this.console.push({ level: 'Info', text: '[cyclade] file chooser intercepted (no OS dialog opened) — call upload() to attach a file' });
      if (this.console.length > 500) this.console.shift();
      this.emit('filechooser', {
        backendNodeId: typeof p.backendNodeId === 'number' ? p.backendNodeId : undefined,
        mode: typeof p.mode === 'string' ? p.mode : undefined,
      });
    } else if (method === 'Page.javascriptDialogOpening') {
      const dialogType = typeof p.type === 'string' ? p.type : 'alert';
      const message = typeof p.message === 'string' ? p.message : '';
      const defaultPrompt = typeof p.defaultPrompt === 'string' ? p.defaultPrompt : undefined;
      if (dialogType === 'beforeunload' || !this.dialogHandler) {
        const accept = dialogType === 'beforeunload' ? true : this.acceptDialogs;
        const rec: DialogRecord = { dialogType, message, accepted: accept };
        this.dialogs.push(rec);
        if (this.dialogs.length > 200) this.dialogs.shift();
        this.emit('dialog', rec);
        const params: Record<string, unknown> = { accept };
        if (dialogType === 'prompt') params.promptText = defaultPrompt ?? '';
        this.send('Page.handleJavaScriptDialog', params).catch(() => {});
      } else {
        const customFn = this.dialogHandler;
        let dialogTimer: ReturnType<typeof setTimeout> | undefined;
        void Promise.race([
          Promise.resolve().then(() => customFn({ dialogType, message, defaultPrompt })),
          new Promise<boolean>((r) => {
            dialogTimer = setTimeout(() => r(this.acceptDialogs), 5000);
            dialogTimer.unref?.();
          }),
        ])
          .finally(() => { if (dialogTimer !== undefined) clearTimeout(dialogTimer); })
          .then((ans) => {
            const accept = typeof ans === 'boolean' ? ans : Boolean(ans?.accept);
            const promptText = typeof ans === 'object' && ans?.promptText !== undefined ? ans.promptText : defaultPrompt ?? '';
            const rec: DialogRecord = { dialogType, message, accepted: accept, ...(dialogType === 'prompt' ? { promptText } : {}) };
            this.dialogs.push(rec);
            if (this.dialogs.length > 200) this.dialogs.shift();
            this.emit('dialog', rec);
            const params: Record<string, unknown> = { accept };
            if (dialogType === 'prompt') params.promptText = promptText;
            return this.send('Page.handleJavaScriptDialog', params);
          })
          .catch(() => {
            const accept = this.acceptDialogs;
            this.send('Page.handleJavaScriptDialog', { accept }).catch(() => {});
          });
      }
    }
  }

  clearEvidence(): void {
    this.dialogs = [];
    this.console = [];
    this.network = [];
    this.netById.clear();
  }

  // ---------------- navigation & readiness ----------------

  async evaluate(expression: string): Promise<unknown> {
    const r = (await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })) as {
      result?: { value?: unknown };
    };
    return r?.result?.value ?? null;
  }

  private async evalAwait(expression: string): Promise<unknown> {
    const r = (await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })) as {
      result?: { value?: unknown };
    };
    return r?.result?.value ?? null;
  }

  /** Navigue et bloque jusqu'à ce que la page soit RÉELLEMENT utilisable —
   * pas jusqu'à `complete`. Readiness = `interactive` (le DOM est parsé, donc
   * perceptible par l'AOM) + quiet mutationnel (SPA/hydratation posée). C'est
   * exactement ce qu'un humain appelle « la page est prête » : le contenu est
   * là et arrête de bouger. `complete` (= TOUTES les sous-ressources : pubs,
   * pixels, iframes tierces) n'arrive JAMAIS sur un site à trackers — s'y
   * accrocher, c'est 20 s de timeout à chaque navigation pour rien. */
  /** Une évaluation qui n'attend PAS : sans réponse en `ms`, `undefined`.
   *  Un document en train d'être remplacé (redirection, page d'attente d'un
   *  moteur au premier contact) ne répond pas avant le plafond CDP de 15 s —
   *  mesuré le 30/11 : c'était toute la lenteur de la première recherche. */
  private async evaluateCourt(expression: string, ms = 1200): Promise<unknown> {
    let minuteur: NodeJS.Timeout | null = null;
    try {
      return await Promise.race([
        this.evaluate(expression),
        new Promise<undefined>((r) => { minuteur = setTimeout(() => r(undefined), ms); }),
      ]);
    } finally {
      if (minuteur) clearTimeout(minuteur);
    }
  }

  async navigate(url: string): Promise<void> {
    this.clearEvidence();
    // lastUrl posé IMMÉDIATEMENT (les frameNavigated la raffinent après
    // redirections) : la classification réseau « même site » et le harnais en
    // dépendent — vide, elle laisserait tout passer.
    this.lastUrl = url;
    await this.send('Page.navigate', { url });
    const deadline = Date.now() + NAV_TIMEOUT_MS;
    // Étape 1 — le DOM doit EXISTER (interactive ou mieux). Seul cas d'échec
    // dur : un document qui ne parse jamais (réseau mort) dans les 20 s.
    let reached = '';
    for (;;) {
      if (Date.now() > deadline) throw new Error(`navigate ${url}: le document n'est jamais devenu interactif (réseau bloqué ?)`);
      try {
        const rs = await this.evaluateCourt('document.readyState');
        if (rs === 'interactive' || rs === 'complete') { reached = String(rs); break; }
      } catch {
        // contexte détruit pendant la navigation — on réessaie
      }
      await sleep(40);
    }
    // Étape 2 — courte grâce pour laisser `complete` finir SI la page est
    // légère ; sinon on n'attend pas (les trackers l'empêchent à jamais).
    if (reached !== 'complete') {
      const graceEnd = Math.min(deadline, Date.now() + NAV_COMPLETE_GRACE_MS);
      while (Date.now() < graceEnd) {
        try { if ((await this.evaluateCourt('document.readyState')) === 'complete') break; } catch { /* contexte détruit */ }
        await sleep(80);
      }
    }
    // Étape 3 — le vrai juge de readiness : le DOM a cessé de muter.
    await this.waitSettled(150, 3000).catch(() => {});
  }

  /** Bloque jusqu'à ce que le DOM n'ait plus muté pendant `quietMs`, ou que
   * `maxMs` s'écoule (plafond dur) — une readiness qui s'adapte à la page. */
  async waitSettled(quietMs: number, maxMs: number): Promise<void> {
    const expr =
      `new Promise(r=>{let t;const d=()=>{try{o.disconnect()}catch(e){}r(true)};` +
      `const reset=()=>{clearTimeout(t);t=setTimeout(d,${quietMs})};` +
      `const own=(n)=>n&&((n.id==='__cyclade_cursor__')||(n.closest&&n.closest('#__cyclade_cursor__')));` +
      `const o=new MutationObserver((ms)=>{for(const m of ms){if(!own(m.target)){reset();return;}}});` +
      `o.observe(document.documentElement,{childList:true,subtree:true,attributes:true,characterData:true});` +
      `reset();setTimeout(d,${maxMs})})`;
    // BORNÉE AUSSI DE NOTRE CÔTÉ : si le document est remplacé pendant l'attente,
    // la promesse de la page ne revient jamais — on attendait alors le plafond
    // CDP (15 s) pour un silence demandé de quelques centaines de millisecondes.
    let minuteur: NodeJS.Timeout | null = null;
    try {
      await Promise.race([
        this.evalAwait(expr),
        new Promise<void>((r) => { minuteur = setTimeout(r, maxMs + 600); }),
      ]);
    } finally {
      if (minuteur) clearTimeout(minuteur);
    }
  }

  // ---------------- géométrie & résolution ----------------

  /** Route une commande vers la session d'un OOPIF (iframe cross-origine,
   * AUTRE process → autre espace de backendNodeId) ou la session principale. */
  private via(sess?: string | null): CdpSend {
    return sess ? (m, p = {}) => this.sendTo(sess, m, p) : this.send;
  }

  /** Décalage (viewport principal) du contenu d'un OOPIF : position du
   * content-box de son <iframe> hôte. Les coordonnées mesurées DANS l'iframe
   * sont locales — pour un vrai clic (Input.* = viewport principal), on
   * ajoute ce décalage. Seul le NŒUD propriétaire est caché (stable pour une
   * navigation) ; sa POSITION est toujours re-lue (elle dépend du scroll). */
  private oopifOwnerCache = new Map<string, { epoch: number; owner: number; ownerSess: string | null }>();
  /** Sessions OOPIF mortes (iframe qui a navigué/disparu) — un id composite
   * qui les référence encore doit échouer AVEC LA RAISON, pas « hors de la
   * vue ». Vidé à chaque navigation top-level (le registre repart de zéro). */
  private deadOopifSessions = new Set<string>();

  /** La session OOPIF est-elle encore vivante ? (vraie = attachée maintenant) */
  isLiveOopif(sess: string): boolean {
    return this.oopif.has(sess);
  }

  // ── Identité de nœud OPAQUE pour le cœur (pas 2 de l'extraction) ──────────
  // Le registre de session manipule des `NodeRef` sans jamais lire backendId/
  // sessionId ; il passe par ces helpers de l'adapter.

  /** Clé stable d'un handle (pour indexer le registre). Opaque au cœur : il ne
   * sait pas qu'elle vaut `sessionId:backendId`. */
  refKey(ref: NodeRef): string {
    const h = _h(ref);
    return `${h.sessionId ?? ''}:${h.backendId}`;
  }

  /**
   * Ce bouton « replié » ouvre-t-il une FENÊTRE (ou un menu) plutôt qu'une
   * rubrique ? Mesuré le 01/12 sur un simulateur officiel : « Donnez votre
   * avis » dit `aria-expanded="false"` comme un accordéon — et ce qu'il
   * commande est un `<dialog>`. La lecture qui déplie les rubriques le
   * cliquait à CHAQUE lecture, et la fenêtre d'avis venait se poser devant le
   * formulaire. On regarde donc ce que le bouton COMMANDE : une fenêtre, un
   * menu, un panneau fixe ne sont pas du contenu replié.
   */
  async ouvreUneFenetre(ref: NodeRef): Promise<boolean> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    const v = await this.callOnNode(
      backend,
      `function(orig){
        if(orig&&orig.nodeType===3) return false;
        const b=this.closest('button,[role=button],summary,a')||this;
        const hp=b.getAttribute('aria-haspopup'); if(hp&&hp!=='false') return true;
        if(b.hasAttribute('popovertarget')||b.hasAttribute('commandfor')||b.getAttribute('data-bs-toggle')==='modal') return true;
        const ids=((b.getAttribute('aria-controls')||'')+' '+(b.getAttribute('aria-owns')||'')).split(/\s+/).filter(Boolean);
        for(const id of ids){
          const t=document.getElementById(id); if(!t) continue;
          if(t.matches('dialog,[role=dialog],[role=alertdialog],[aria-modal=true],[role=menu],[role=listbox],[popover]')) return true;
          if(t.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true]')) return true;
          if(getComputedStyle(t).position==='fixed') return true;
        }
        return getComputedStyle(b).position==='fixed';
      }`,
      sess,
    ).catch(() => false);
    return v === true;
  }

  /** Le nœud est-il encore DANS la page ? Une page qui se redessine garde ses
   *  anciens nœuds en mémoire un moment : ils répondent, mais plus rien de ce
   *  qu'on leur fait ne se voit. Dans le doute (pas de réponse), on dit oui —
   *  le geste, lui, donnera la vraie raison. */
  async dansLaPage(ref: NodeRef): Promise<boolean> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    try {
      const v = await this.callOnNode(backend, 'function(orig){ const n = orig || this; return n.isConnected === true; }', sess);
      return v !== false;
    } catch (e) {
      // Le moteur ne sait plus résoudre ce nœud : il a été libéré.
      return !/stale node|No node with given id|Could not find node|nodeId/i.test(String((e as Error)?.message ?? ''));
    }
  }

  /** Le handle est-il encore vivant ? (un OOPIF navigué/remplacé est mort.) */
  isLiveRef(ref: NodeRef): boolean {
    const s = _h(ref).sessionId;
    return !s || this.isLiveOopif(s);
  }

  /** Deux handles sont-ils sur la MÊME surface ? (garde drag cross-cadre.) */
  sameSurface(a: NodeRef, b: NodeRef): boolean {
    return (_h(a).sessionId ?? null) === (_h(b).sessionId ?? null);
  }

  /** Le handle est-il sur la surface principale (pas un OOPIF) ? */
  inMainSurface(ref: NodeRef): boolean {
    return !_h(ref).sessionId;
  }

  /** Requêtes APPLICATIVES mesurées EN VOL — le signal moteur qui pilote
   * l'extension de la fenêtre d'attente post-action : un fetch parti mais
   * sans réponse promet un re-render à venir. DEUX filtres, sinon le signal
   * ment sur les vrais sites :
   * - type xhr/fetch (une image/preload ne promet pas de re-render) ;
   * - MÊME SITE que la page (les analytics/beacons — souvent en fetch aussi —
   *   sont cross-site : sans ce filtre, chaque action sur un site chargé en
   *   trackers paierait l'extension pour du bruit qui ne re-rendra jamais).
   * Bornage par l'âge (8 s) : jamais otage d'un long-polling éternel — et une
   * réponse arrivée puis muette n'est plus en vol (voir aom-core/reseau.ts). */
  inflightAppRequests(quoi: 'vol' | 'flux' = 'vol'): number {
    const now = Date.now();
    const pageSite = siteOf(this.lastUrl);
    const juge = quoi === 'flux' ? fluxEnCours : encoreEnVol;
    return this.network.filter(
      (e) =>
        (e.resourceType === 'xhr' || e.resourceType === 'fetch') &&
        juge(e, now) &&
        (pageSite === '' || siteOf(e.url) === pageSite),
    ).length;
  }

  isDeadOopif(sess: string): boolean {
    return this.deadOopifSessions.has(sess);
  }
  /** Delta (dx,dy) entre le repère LOCAL au frame du nœud et le repère RACINE
   * de la cible : quads CDP (racine-de-cible) − rect JS (frame-local). Nul pour
   * un nœud du frame racine ; égal à la position de l'iframe pour un frame
   * imbriqué — y compris CROSS-ORIGINE same-process (frameElement interdit). */
  private async frameDelta(backend: number, localX: number, localY: number, sess?: string | null): Promise<[number, number]> {
    try {
      const r = (await this.via(sess)('DOM.getContentQuads', { backendNodeId: backend })) as { quads?: number[][] };
      const q = r?.quads?.[0];
      if (!q || q.length < 2) return [0, 0];
      return [q[0] - localX, q[1] - localY];
    } catch {
      return [0, 0];
    }
  }

  private async oopifOffset(sess: string, depth = 0): Promise<[number, number]> {
    if (depth > 4) return [0, 0]; // garde-fou (cycle impossible en pratique)
    const frameId = this.oopif.get(sess);
    if (!frameId) return [0, 0];
    try {
      // Le nœud propriétaire <iframe> ne change pas pendant une navigation → caché.
      // NIVEAU N : le propriétaire peut vivre dans la session PRINCIPALE (null)
      // ou dans une AUTRE session OOPIF (iframe dans iframe cross-origine) —
      // on cherche, et on retient QUI répond (ownerSess).
      let owner = this.oopifOwnerCache.get(sess);
      if (!owner || owner.epoch !== this.navEpoch) {
        let found: { owner: number; ownerSess: string | null } | null = null;
        const r = (await this.send('DOM.getFrameOwner', { frameId }).catch(() => null)) as { backendNodeId?: number } | null;
        if (typeof r?.backendNodeId === 'number') found = { owner: r.backendNodeId, ownerSess: null };
        else {
          for (const cand of this.oopif.keys()) {
            if (cand === sess) continue;
            const r2 = (await this.sendTo(cand, 'DOM.getFrameOwner', { frameId }).catch(() => null)) as { backendNodeId?: number } | null;
            if (typeof r2?.backendNodeId === 'number') { found = { owner: r2.backendNodeId, ownerSess: cand }; break; }
          }
        }
        if (!found) return [0, 0];
        owner = { epoch: this.navEpoch, owner: found.owner, ownerSess: found.ownerSess };
        this.oopifOwnerCache.set(sess, owner);
      }
      // La POSITION de l'iframe est VIEWPORT-RELATIVE : elle bouge à CHAQUE
      // scroll/reflow de la page. On la re-lit toujours (jamais cachée) — un
      // offset caché sur navEpoch était périmé dès le premier scroll, et un clic
      // dans une iframe de paiement/commentaires partait des centaines de px
      // trop haut, sur le mauvais élément. Lue dans la session du PROPRIÉTAIRE,
      // puis composée avec l'offset de CETTE session (récursion = la chaîne).
      const via = owner.ownerSess ? this.sendTo.bind(this, owner.ownerSess) : this.send.bind(this);
      const r = (await via('DOM.getContentQuads', { backendNodeId: owner.owner })) as { quads?: number[][] };
      const q = r?.quads?.[0];
      if (!q || q.length < 2) return [0, 0];
      if (!owner.ownerSess) return [q[0], q[1]];
      const [px, py] = await this.oopifOffset(owner.ownerSess, depth + 1);
      return [q[0] + px, q[1] + py];
    } catch {
      return [0, 0];
    }
  }

  /** Centre viewport-PRINCIPAL, conscient des transforms, résolu frais —
   * pour un nœud d'OOPIF, le centre local est décalé par l'iframe hôte. */
  async quadCenter(backend: number, sess?: string | null): Promise<[number, number] | null> {
    let r: { quads?: number[][] };
    try {
      r = (await this.via(sess)('DOM.getContentQuads', { backendNodeId: backend })) as { quads?: number[][] };
    } catch {
      return null;
    }
    const q = r?.quads?.[0];
    if (!q || q.length < 8) return null;
    const [ox, oy] = sess ? await this.oopifOffset(sess) : [0, 0];
    return [(q[0] + q[2] + q[4] + q[6]) / 4 + ox, (q[1] + q[3] + q[5] + q[7]) / 4 + oy];
  }

  private async resolveObject(backend: number, sess?: string | null): Promise<string> {
    const r = (await this.via(sess)('DOM.resolveNode', { backendNodeId: backend })) as {
      object?: { objectId?: string };
    };
    const id = r?.object?.objectId;
    if (!id) throw new Error(`stale node ${backend}`);
    return id;
  }

  async callOnNode(backend: number, functionDeclaration: string, sess?: string | null): Promise<unknown> {
    const objectId = await this.resolveObject(backend, sess);
    // Un nœud TEXTE n'a ni getBoundingClientRect ni closest — mais un cerveau
    // agit en permanence sur des hits de find qui SONT des nœuds texte (« glisse
    // "Gamma" », « clique "Détails" »). On re-lie au parentElement : la
    // géométrie/le style du texte, c'est ceux de son élément porteur.
    const wrapped = `function(){ const target = (this && this.nodeType === 3 && this.parentElement) ? this.parentElement : this; return (${functionDeclaration}).call(target, this); }`;
    try {
      const r = (await this.via(sess)('Runtime.callFunctionOn', { objectId, functionDeclaration: wrapped, returnByValue: true })) as {
        result?: { value?: unknown };
      };
      return r?.result?.value ?? null;
    } finally {
      void this.via(sess)('Runtime.releaseObject', { objectId }).catch(() => {});
    }
  }

  /** La cible ENGLOBE-t-elle le nœud touché ? (identité, ou descendance dans
   *  l'arbre COMPOSÉ — `contains` ne traverse pas une frontière shadow, on
   *  remonte donc aussi par `host`.) Sert au repli navigateur : on n'accepte un
   *  point que si le nœud que le MOTEUR y trouve est bien la cible ou vit
   *  dedans — jamais un voisin qui passait par là. */
  private async nodeEnglobe(backend: number, autre: number, sess?: string | null): Promise<boolean> {
    if (backend === autre) return true;
    let objectId: string | undefined;
    let autreId: string | undefined;
    try {
      objectId = await this.resolveObject(backend, sess);
      const r = (await this.via(sess)('DOM.resolveNode', { backendNodeId: autre })) as { object?: { objectId?: string } };
      autreId = r?.object?.objectId;
      if (!autreId) return false;
      const res = (await this.via(sess)('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration:
          'function(h){ if(!h) return false; let n=h; while(n){ if(n===this) return true; n=n.parentNode||n.host; } return false; }',
        arguments: [{ objectId: autreId }],
        returnByValue: true,
      })) as { result?: { value?: unknown } };
      return res?.result?.value === true;
    } catch {
      return false;
    } finally {
      if (objectId) void this.via(sess)('Runtime.releaseObject', { objectId }).catch(() => {});
      if (autreId) void this.via(sess)('Runtime.releaseObject', { objectId: autreId }).catch(() => {});
    }
  }

  /** Le verdict `Perceivable` d'un nœud — un appel atomique dans le moteur :
   * computed style, ascendance aria-hidden/inert, boîte viewport, et
   * hit-test à son propre centre. Vérités moteur, pas des suppositions. */
  async perceivable(backend: number, sess?: string | null): Promise<Perceivable> {
    const func = `function(){
      const s=getComputedStyle(this), r=this.getBoundingClientRect();
      const cx=r.x+r.width/2, cy=r.y+r.height/2;
      const hit=document.elementFromPoint(cx,cy);
      return {display:s.display, visibility:s.visibility, opacity:parseFloat(s.opacity)||0,
        ariaHidden:!!this.closest('[aria-hidden="true"]'), inert:this.closest('[inert]')!=null,
        w:r.width, h:r.height, x:r.x, y:r.y, vw:innerWidth, vh:innerHeight,
        topmost: hit ? (hit===this || this.contains(hit)) : false};
    }`;
    const v = (await this.callOnNode(backend, func, sess)) as Record<string, unknown> | null;
    if (!v) return 'displayNone';
    const s = (k: string) => (typeof v[k] === 'string' ? (v[k] as string) : '');
    const n = (k: string, d: number) => (typeof v[k] === 'number' ? (v[k] as number) : d);
    const b = (k: string) => v[k] === true;
    const [w, h, x, y, vw, vh] = [n('w', 0), n('h', 0), n('x', 0), n('y', 0), n('vw', 0), n('vh', 0)];
    if (s('display') === 'none') return 'displayNone';
    if (s('visibility') === 'hidden') return 'visibilityHidden';
    if (n('opacity', 1) === 0) return 'opacity0';
    if (b('ariaHidden')) return 'ariaHidden';
    if (b('inert')) return 'inert';
    if (w === 0 || h === 0 || x + w <= 0 || y + h <= 0 || x >= vw || y >= vh) return 'offscreen';
    if (!b('topmost')) return 'covered';
    return 'visible';
  }

  // ---------------- actions ----------------

  /** Amène l'élément dans le viewport et renvoie son centre viewport (px CSS),
   * ou null s'il reste inatteignable. Essaie `scrollIntoViewIfNeeded`, puis
   * un `scrollIntoView({block:'center'})` réel, en re-mesurant à chaque fois —
   * un élément trouvé « hors-écran » (doublon de menu, lazy, ancre basse) doit
   * être réellement ramené sous le pointeur, pas cliqué dans le vide. */
  /** Amène un nœud opaque (`NodeRef`) dans le viewport (X + Y, conteneurs imbriqués inclus). */
  async bringIntoViewRef(ref: NodeRef): Promise<[number, number] | null> {
    const { backendId, sessionId } = _h(ref);
    return this.bringIntoView(backendId, sessionId);
  }

  /** Défile explicitement TOUS les ancêtres scrollables en X et en Y (tableaux larges `overflow-x:auto`, panneaux scindés). */
  private async scrollAncestorsXY(backend: number, sess?: string | null): Promise<void> {
    await this.callOnNode(
      backend,
      `function(orig){
        const el = (orig && orig.nodeType === 3) ? orig.parentElement : this;
        if (!el || !el.getBoundingClientRect) return;
        const up = (n) => n ? (n.parentElement || (n.getRootNode && n.getRootNode().host) || null) : null;
        let p = up(el);
        while (p && p !== document.documentElement && p !== document.body) {
          const cs = getComputedStyle(p);
          const ox = cs.overflowX, oy = cs.overflowY;
          const canX = p.scrollWidth > p.clientWidth + 2 && /auto|scroll|overlay/i.test(ox);
          const canY = p.scrollHeight > p.clientHeight + 2 && /auto|scroll|overlay/i.test(oy);
          if (canX || canY) {
            const r = el.getBoundingClientRect();
            const pr = p.getBoundingClientRect();
            if (canX) p.scrollTo({ left: p.scrollLeft + (r.left + r.width * 0.5) - (pr.left + pr.width * 0.5), behavior: 'instant' });
            if (canY) p.scrollTo({ top: p.scrollTop + (r.top + r.height * 0.5) - (pr.top + pr.height * 0.5), behavior: 'instant' });
          }
          p = up(p);
        }
        const r = el.getBoundingClientRect();
        const dx = (r.left + r.width * 0.5) - innerWidth * 0.5;
        const dy = (r.top + r.height * 0.5) - innerHeight * 0.5;
        if (Math.abs(dx) > innerWidth * 0.35 || Math.abs(dy) > innerHeight * 0.35 || r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) {
          window.scrollBy({ left: dx, top: dy, behavior: 'instant' });
        }
      }`,
      sess,
    ).catch(() => {});
  }

  async bringIntoView(backend: number, sess?: string | null): Promise<[number, number] | null> {
    // Volontairement un contrôle GROSSIER (bornes fenêtre) — pas un hit-test :
    // c'est le rôle de `verifiedPoint` (appelé juste après par `clickNode`) de
    // décider si le point est RÉELLEMENT cliquable, avec son diagnostic
    // « recouvert par X » qui nomme le bloqueur. Un hit-test ICI confondait
    // deux causes différentes (élément juste clippé par le scroll d'un
    // conteneur → bornes OK, un nouveau scroll règle ça ; élément VOLONTAIREMENT
    // recouvert par une modale → bornes OK aussi, mais aucun scroll n'y changera
    // rien) et transformait un « recouvert par <div.overlay> » utile en un
    // vague « hors de la vue » — alors que `scrollIntoViewIfNeeded` tourne de
    // toute façon, inconditionnellement, juste en dessous : le scroll d'un
    // conteneur imbriqué se fait sans que cette fonction ait besoin d'en juger.
    // Bornes mesurées DANS le document du nœud (local = global pour le frame
    // principal ; local iframe pour un OOPIF) ; le retour est converti en
    // coordonnées du viewport PRINCIPAL (celles des Input.*).
    const inViewport = async (): Promise<[number, number] | null> => {
      const c = (await this.callOnNode(
        backend,
        // Mesure LOCALE au frame du nœud (Range pour un nœud texte — le
        // wrapper re-lie \`this\` au parent, l'original arrive en argument).
        `function(orig){
          let r; if(orig&&orig.nodeType===3){const g=document.createRange();g.selectNode(orig);r=g.getBoundingClientRect();}else{r=this.getBoundingClientRect();}
          const cx=r.x+r.width/2,cy=r.y+r.height/2;
          return (r.width>0&&r.height>0&&cx>=0&&cy>=0&&cx<=innerWidth&&cy<=innerHeight)?[cx,cy,r.x,r.y]:null}`,
        sess,
      ).catch(() => null)) as [number, number, number, number] | null;
      if (!c) return null;
      // Composition : local → racine-de-cible (delta quads, couvre les frames
      // same-process même cross-origine) → viewport principal (chaîne OOPIF).
      const [fdx, fdy] = await this.frameDelta(backend, c[2], c[3], sess);
      const [ox, oy] = sess ? await this.oopifOffset(sess) : [0, 0];
      const gx = c[0] + fdx + ox;
      const gy = c[1] + fdy + oy;
      // Le verdict final se juge dans le viewport PRINCIPAL : « visible dans
      // sa frame » ne suffit pas si la frame est sous le pli de la page.
      if (fdx !== 0 || fdy !== 0 || sess) {
        const mv = (await this.evaluate('[innerWidth,innerHeight]').catch(() => null)) as number[] | null;
        const [mvw, mvh] = Array.isArray(mv) ? mv : [1e9, 1e9];
        if (!(gx >= 0 && gy >= 0 && gx <= mvw && gy <= mvh)) return null;
      }
      return [gx, gy];
    };
    // Fait défiler TOUTE la chaîne : le nœud dans sa frame, puis chaque <iframe>
    // hôte dans SON document (jusqu'à la page principale) — sinon un contenu
    // d'iframe sous le pli principal reste inatteignable.
    const scrollChain = async () => {
      await this.via(sess)('DOM.scrollIntoViewIfNeeded', { backendNodeId: backend }).catch(() => {});
      let cur = sess ?? null;
      for (let hop = 0; cur && hop < 4; hop++) {
        const owner = this.oopifOwnerCache.get(cur);
        if (!owner) break;
        await this.via(owner.ownerSess)('DOM.scrollIntoViewIfNeeded', { backendNodeId: owner.owner }).catch(() => {});
        cur = owner.ownerSess;
      }
    };
    // MESURE D'ABORD : la cible est presque toujours déjà à l'écran (le modèle
    // agit sur ce qu'il vient de voir dans la carte résidente). Si son centre
    // est déjà dans le viewport, on renvoie tout de suite — on évite le scroll +
    // le sleep(30) inconditionnels payés à CHAQUE clic/saisie sur le cas commun.
    // (Un élément clippé par un conteneur mais dans les bornes fenêtre échouera
    // au hit-test de verifiedPoint, dont la récupération scrolle alors.)
    let c = await inViewport();
    if (c) return c;
    await scrollChain();
    await sleep(30);
    c = await this.immobile(await inViewport(), inViewport, backend, sess);
    if (c) return c;
    // Deuxième tentative : un vrai scrollIntoView centré INSTANTANÉ (immunisé contre `scroll-behavior: smooth`).
    await this.callOnNode(backend, "function(){try{this.scrollIntoView({block:'center',inline:'center',behavior:'instant'})}catch{this.scrollIntoView({block:'center',inline:'center'})}}", sess).catch(() => {});
    await sleep(60);
    c = await this.immobile(await inViewport(), inViewport, backend, sess);
    if (c) return c;
    // Troisième tentative (Cyclade scroll-ancestors) : défilement explicite X + Y de TOUS les ancêtres scrollables
    // (indispensable pour les tableaux larges overflow-x:auto en panneau 518 px et les colonnes sticky).
    await this.scrollAncestorsXY(backend, sess);
    await sleep(80);
    return this.immobile(await inViewport(), inViewport, backend, sess);
  }

  /**
   * APRÈS UN DÉFILEMENT, LA CIBLE DOIT S'IMMOBILISER AVANT QU'ON LA VISE.
   *
   * Mesuré le 01/12 sur un vrai catalogue de composants (ses filtres techniques : des listes
   * défilantes dans une rangée défilante) : cliquer une option hors de l'écran la faisait venir —
   * défilement animé — et le clic partait pendant qu'elle bougeait encore. Il tombait à côté, sans
   * erreur : l'option n'était pas prise, et le filtre « appliqué » ne filtrait rien. Le même clic,
   * une seconde plus tard, prenait. On ne vise donc qu'une cible qui tient en place : deux mesures de
   * suite au même endroit (une demi-seconde au plus, payée seulement quand il a fallu défiler).
   *
   * …ET QUI A REPRIS SA PRISE. Une longue liste coupe la prise de ses lignes pendant qu'elle défile
   * (`pointer-events: none`, rétabli un instant après le dernier mouvement) : visée à ce moment-là, la
   * ligne « ne peut pas recevoir le clic par construction », le clic était confié à son conteneur — et
   * perdu, une fois sur trois encore après la règle ci-dessus. Une prise coupée juste après un
   * défilement s'attend (un quart de seconde au plus) ; si elle reste coupée, c'est le dessin de la page,
   * et le clic part comme avant.
   */
  private async immobile(c: [number, number] | null, mesurer: () => Promise<[number, number] | null>, backend?: number, sess?: string | null): Promise<[number, number] | null> {
    // (une rangée qui se recale toute seule après le défilement — `scroll-snap` — peut sortir la cible
    //  de la vue un instant, ou pour de bon : on suit jusqu'au calme, et c'est l'état FINAL qui compte.)
    let dernier: [number, number] | null = c;
    let calme = 0;
    for (let i = 0; i < 9; i++) {
      await sleep(60);
      const m = await mesurer();
      const pareil = m && dernier ? Math.abs(m[0] - dernier[0]) < 0.5 && Math.abs(m[1] - dernier[1]) < 0.5 : m === dernier;
      calme = pareil ? calme + 1 : 0;
      dernier = m;
      if (calme >= 2) break;
    }
    if (!dernier || backend == null) return dernier;
    const sansPrise = async (): Promise<boolean> =>
      (await this.callOnNode(backend, "function(){return this.nodeType===1&&getComputedStyle(this).pointerEvents==='none'}", sess).catch(() => false)) === true;
    let attendu = false;
    for (let i = 0; i < 4 && (await sansPrise()); i++) { attendu = true; await sleep(70); }
    return attendu ? ((await mesurer()) ?? dernier) : dernier;
  }

  /** Infos utiles pour choisir le bon chemin de clic : est-ce un lien (`<a
   * href>`) à suivre par navigation directe, un submit de formulaire, etc.
   * Un clic souris synthétique ne déclenche pas toujours la navigation d'un
   * lien SPA — pour un lien, mieux vaut résoudre le href et naviguer. */
  async clickTargetInfo(backend: number): Promise<{ tag: string; href: string | null; isSubmit: boolean }> {
    const info = (await this.callOnNode(
      backend,
      `function(){
        const a = this.closest && this.closest('a[href]');
        const href = a ? a.getAttribute('href') : (this.tagName==='A' ? this.getAttribute('href') : null);
        const tag = (a || this).tagName.toLowerCase();
        const type = (this.getAttribute && (this.getAttribute('type')||'')).toLowerCase();
        const isSubmit = this.tagName==='BUTTON' && type!=='button' && !!this.closest('form') || type==='submit';
        return { tag, href, isSubmit: !!isSubmit };
      }`,
    ).catch(() => null)) as { tag?: string; href?: string | null; isSubmit?: boolean } | null;
    return { tag: info?.tag ?? '', href: info?.href ?? null, isSubmit: info?.isSubmit ?? false };
  }

  /** L'URL ABSOLUE du lien porté par un nœud (ou son ancêtre `<a>`), ou null.
   *  Sert à OUVRIR une carte dans un onglet sans quitter la liste : on résout
   *  le href dans le document (relatif → absolu), comme le ferait un clic
   *  milieu. Aucun geste, aucune navigation — juste l'adresse. */
  async linkUrlOfNode(ref: NodeRef): Promise<string | null> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    const info = (await this.callOnNode(
      backend,
      `function(){
        const abs = (h) => { try { return new URL(h, location.href).href; } catch(e){ return null; } };
        const bon = (h) => h && !/^(#|javascript:|mailto:|tel:)/i.test(h);
        // 1) la carte EST (dans) un lien — cas Amazon, Zalando (closest remonte).
        const up = this.closest && this.closest('a[href]');
        if (up && bon(up.getAttribute('href'))) return abs(up.getAttribute('href'));
        if (this.tagName === 'A' && bon(this.getAttribute('href'))) return abs(this.getAttribute('href'));
        // 2) la carte CONTIENT le lien — cas Hacker News, forums (le titre est
        //    un descendant). On prend le lien le plus SUBSTANTIEL : le titre
        //    porte le plus de texte, jamais la flèche de vote ou une icône.
        const liens = (this.querySelectorAll ? [...this.querySelectorAll('a[href]')] : [])
          .filter((a) => bon(a.getAttribute('href')));
        if (!liens.length) return null;
        liens.sort((a, b) => (b.textContent||'').trim().length - (a.textContent||'').trim().length);
        return abs(liens[0].getAttribute('href'));
      }`,
      sess,
    ).catch(() => null)) as string | null;
    return typeof info === 'string' && /^https?:/i.test(info) ? info : null;
  }

  /** La CHAÎNE de backendNodeId de l'élément au SOMMET à un point viewport, en
   * REMONTANT le DOM (self → parent → …). Identité DOM exacte (elementFromPoint
   * + describeNode + parentElement), insensible aux coordonnées AOM/scroll. La
   * couche session mappe le 1er ancêtre présent dans le registre → un id AOM
   * actionnable pour nommer le bloqueur d'un clic. */
  async backendChainAt(x: number, y: number, maxHops = 8): Promise<number[]> {
    const expr = `(()=>{let el=document.elementFromPoint(${Math.round(x)},${Math.round(y)}); while(el&&el.shadowRoot){const i=el.shadowRoot.elementFromPoint(${Math.round(x)},${Math.round(y)}); if(!i||i===el)break; el=i;} return el||null;})()`;
    const r = (await this.send('Runtime.evaluate', { expression: expr, returnByValue: false }).catch(() => null)) as { result?: { objectId?: string } } | null;
    let objectId = r?.result?.objectId;
    const chain: number[] = [];
    for (let hop = 0; objectId && hop < maxHops; hop++) {
      try {
        const d = (await this.send('DOM.describeNode', { objectId })) as { node?: { backendNodeId?: number } };
        if (typeof d?.node?.backendNodeId === 'number') chain.push(d.node.backendNodeId);
      } catch {
        break;
      }
      const pr = (await this.send('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function(){return this.parentElement || (this.getRootNode && this.getRootNode().host) || null;}', returnByValue: false }).catch(() => null)) as { result?: { objectId?: string } } | null;
      objectId = pr?.result?.objectId;
    }
    return chain;
  }

  /** L'ordre des TEXTES des frères d'un nœud (les enfants de son parent) —
   * DOM-direct, pour détecter un RÉORDONNANCEMENT sans marcher l'arbre AOM
   * (fragile : conteneur mal ciblé, ids réattribués). Le nœud bougé garde son
   * backendId, donc on lit avant/après avec la même ref. */
  async siblingTexts(ref: NodeRef): Promise<string[]> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    const fn = `function(){ const p=this.parentElement; if(!p) return []; return [...p.children].map(c=>((c.textContent||'').replace(/\\s+/g,' ').trim().slice(0,30))).filter(Boolean); }`;
    const r = (await this.callOnNode(backend, fn, sess).catch(() => null)) as string[] | null;
    return Array.isArray(r) ? r : [];
  }

  /** CLIC DROIT sur un nœud → menu contextuel natif (button:'right'). Un humain
   * fait ça (copier une image, ouvrir dans un onglet, options d'une cellule). */
  async rightClickNode(ref: NodeRef): Promise<void> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    await this.bringIntoView(backend, sess);
    const pt = await this.verifiedPoint(backend, sess);
    const [x, y] = pt.ok ? [pt.x, pt.y] : (await this.bringIntoView(backend, sess)) ?? [0, 0];
    await this.showCursorAt(x, y, true);
    await this.dispatchMouse('mouseMoved', x, y);
    await this.dispatchMouse('mousePressed', x, y, { button: 'right', buttons: 2, clickCount: 1 });
    await sleep(20);
    await this.dispatchMouse('mouseReleased', x, y, { button: 'right', buttons: 0, clickCount: 1 });
  }

  /** Clique l'élément — le ramène dans la vue, garde d'occlusion, curseur
   * visible, vrai press/release. Le centre est résolu APRÈS stabilisation du
   * scroll (mesurer trop tôt visait l'ancienne position → raté). Un élément
   * qui reste hors-écran lève une erreur CLAIRE plutôt qu'un clic dans le
   * vide silencieux. */
  /** Le point de clic CHIRURGICAL : on ne clique jamais « au centre en
   * espérant ». On teste des points candidats (centre du plus grand fragment,
   * centre de chaque fragment — un lien sur 2 lignes a 2 boîtes —, centre du
   * bounding, bord gauche du texte) et on hit-teste CHACUN au pixel près :
   * le point est retenu seulement si `elementFromPoint` y touche le nœud
   * lui-même, un descendant (span dans un lien) ou un ancêtre (label autour
   * d'un input). Sinon on rapporte QUI bloque — diagnostic honnête au lieu
   * d'un clic dans le vide. C'est LA différence entre « le check passait au
   * centre du bounding mais le clic partait au centre du quad » (deux points
   * différents → faux négatifs) et un seul point, vérifié, cliqué. */
  private async verifiedPoint(backend: number, sess?: string | null): Promise<{ ok: true; x: number; y: number } | { ok: false; blocker: string | null; blockerBackends?: number[] }> {
    const fn = `function(orig){
      let rs,r0;
      if(orig&&orig.nodeType===3){const g=document.createRange();g.selectNode(orig);rs=[...g.getClientRects()];r0=g.getBoundingClientRect();}
      else{rs=[...this.getClientRects()];r0=this.getBoundingClientRect();}
      if(!rs.length){ if(r0.width>0&&r0.height>0) rs.push(r0); else return {ok:false,blocker:null}; }
      const big=rs.reduce((a,b)=>(b.width*b.height>a.width*a.height?b:a),rs[0]);
      const pts=[];
      // LE TEXTE D'ABORD quand la boite deborde nettement de son contenu :
      // les zones tactiles etendues (SERP Google : liens de resultats, chips)
      // descendent sous le visuel — le centre de BOITE tombe alors « un poil
      // en bas » du texte, et deux boites voisines peuvent se chevaucher.
      // On vise la ligne de texte au plus grand corps ; le hit-test garde
      // toutes ses gardes derriere. Universel, rien de code en dur par site.
      if(!(orig&&orig.nodeType===3)&&this.nodeType===1){
        try{
          const g2=document.createRange();g2.selectNodeContents(this);
          const trs=[...g2.getClientRects()].filter(q=>q.width>1&&q.height>1&&q.height<=big.height*0.75);
          if(trs.length){
            const tb=trs.reduce((a,b)=>(b.height>a.height||(b.height===a.height&&b.width*b.height>a.width*a.height)?b:a),trs[0]);
            pts.push([tb.x+tb.width/2,tb.y+tb.height/2]);
          }
        }catch(e){/* range indisponible : candidats classiques */}
      }
      pts.push([big.x+big.width/2,big.y+big.height/2]);
      for(const r of rs) pts.push([r.x+r.width/2,r.y+r.height/2]);
      pts.push([r0.x+r0.width/2,r0.y+r0.height/2]);
      pts.push([big.x+Math.min(12,big.width/3),big.y+big.height/2]);
      pts.push([big.x+big.width-Math.min(12,big.width/3),big.y+big.height/2]);
      const vw=innerWidth,vh=innerHeight;
      // CIBLE NON-HIT-TESTABLE PAR CONSTRUCTION : visibility et pointer-events
      // s'HERITENT (le calcule du noeud suffit) ; l'opacite ne s'herite pas,
      // on la multiplie le long de l'arbre COMPOSE (parent ou hote shadow).
      // Un tel noeud ne recevra JAMAIS le hit : la page dessine son visuel
      // ailleurs et ecoute le clic par DELEGATION (un anctre - body chez
      // Cloudflare Turnstile, un label chez les cases stylees). Exiger que le
      // hit soit la cible elle-meme est alors insatisfiable par construction.
      const csT=this.nodeType===1?getComputedStyle(this):null;
      let effO=1;{let n=this;while(n&&n.nodeType===1&&effO>0){effO*=parseFloat(getComputedStyle(n).opacity)||1;n=n.parentElement||(n.getRootNode&&n.getRootNode().host)||null;}}
      const UNHIT=!!csT&&(csT.visibility!=='visible'||csT.pointerEvents==='none'||effO===0);
      // h est-il un ANCETRE COMPOSE de la cible ? (marche a travers shadow)
      const anc=(a,b)=>{let n=b;while(n){if(n===a)return true;n=n.parentNode||n.host;}return false;};
      // h vit-il dans un label ASSOCIE a la cible ? (le navigateur transfere
      // l'activation d'un label a son controle : garantie de plateforme)
      const viaLabel=(h,t)=>{const l=h&&h.closest?h.closest('label'):null;return !!l&&(l.control===t||anc(l,t));};
      // LE JUMEAU POSE DESSUS : le vrai controle (un input transparent) est
      // pose PAR-DESSUS son habillage - le bouton « Depart Aujourd'hui » de
      // FlixBus est recouvert par input#dateInput-from, qui est le controle.
      // Meme widget (un proche ancetre commun), meme place (les deux boites se
      // recouvrent), meme taille ou presque : cliquer la, c'est cliquer LUI -
      // ce que fait une main. Un calque large, lui, reste un obstacle.
      const jumeau=(h,t)=>{
        if(!h||h.nodeType!==1||t.nodeType!==1) return false;
        if(!(/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(h.tagName)||/^(button|combobox|textbox|searchbox)$/.test((h.getAttribute&&h.getAttribute('role'))||''))) return false;
        const a=h.getBoundingClientRect(),b=r0;
        const ix=Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left)),iy=Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
        const sa=a.width*a.height,sb=b.width*b.height;
        if(!sa||!sb||ix*iy<0.6*Math.min(sa,sb)||sa>4*sb) return false;
        let p=t.parentElement;
        for(let i=0;i<4&&p;i++){ if(p.contains(h)) return true; p=p.parentElement; }
        return false;
      };
      let blocker=null,blockerPt=null;
      for(const [x,y] of pts){
        if(!(x>=0&&y>=0&&x<vw&&y<vh)) continue;
        let h=document.elementFromPoint(x,y);
        if(!h) continue;
        while(h.shadowRoot){const i=h.shadowRoot.elementFromPoint(x,y);if(!i||i===h)break;h=i;}
        if(${HIT_OK}) return {ok:true,x,y,rx:r0.x,ry:r0.y};
        // Shadow root FERME : document.elementFromPoint s'arrete sur l'hote shadow (h.shadowRoot === null).
        // Si h est un hote shadow sur la chaine composee de \`this\` ET que chaque ShadowRoot intermediaire
        // (accessible directement depuis \`this.getRootNode()\`) touche bien la cible (aucun masque interne
        // ni externe), le point est garanti libre.
        if(this.getRootNode&&this.getRootNode()!==this.ownerDocument){
          let cur=this,r=cur.getRootNode&&cur.getRootNode(),okChain=true,reached=false;
          for(let sd=0;sd<8&&r&&r.host;sd++){
            if(typeof r.elementFromPoint==='function'){
              const rh=r.elementFromPoint(x,y);
              if(!rh||(rh!==cur&&!(cur.contains&&cur.contains(rh)))){okChain=false;break;}
            }
            cur=r.host;
            if(cur===h){reached=true;break;}
            r=cur.getRootNode&&cur.getRootNode();
          }
          if(okChain&&reached) return {ok:true,x,y,rx:r0.x,ry:r0.y,via:'closed-shadow'};
        }
        // Delegation : hit dans un label associe (toujours sur), ou — pour une
        // cible invisible par construction SEULEMENT — hit sur un ancetre
        // compose (le clic bulle jusqu'au listener delegue). Une cible VISIBLE
        // garde la porte stricte : accepter un ancetre pour elle faisait rater
        // un bouton sur douze en bord de liste scrollable (cf. HIT_OK).
        if(viaLabel(h,this)) return {ok:true,x,y,rx:r0.x,ry:r0.y,via:'label'};
        if(UNHIT&&anc(h,this)) return {ok:true,x,y,rx:r0.x,ry:r0.y,via:'delegation'};
        if(jumeau(h,this)) return {ok:true,x,y,rx:r0.x,ry:r0.y,via:'jumeau'};
        if(!blocker){
          const id=h.id?'#'+h.id:'';
          const cls=(typeof h.className==='string'&&h.className)?'.'+h.className.split(/\\s+/).filter(Boolean).slice(0,2).join('.'):'';
          const txt=(h.getAttribute&&(h.getAttribute('aria-label')||h.getAttribute('placeholder'))||h.textContent||'').replace(/\\s+/g,' ').trim().slice(0,40);
          blocker=(h.tagName||'?').toLowerCase()+id+cls+(txt?(' « '+txt+' »'):'');
          blockerPt=[x,y];
        }
      }
      // Les points candidats sont rendus AVEC le refus : quand le hit-test JS
      // echoue, le navigateur est reinterroge sur CES memes points (voir le
      // repli cote moteur) — il perce les shadow roots FERMES, que JS ne voit
      // pas : shadowRoot y vaut null, et le retargeting rabat le resultat sur
      // un ancetre du document).
      return {ok:false,blocker,blockerPt,rx:r0.x,ry:r0.y,sx:scrollX||0,sy:scrollY||0,
        cands:pts.filter(function(p){return p[0]>=0&&p[1]>=0&&p[0]<vw&&p[1]<vh;}),
        dbg:{unhit:UNHIT,vis:csT?csT.visibility:'?',pe:csT?csT.pointerEvents:'?',tag:this.tagName,
             inShadow:!!(this.getRootNode&&this.getRootNode()!==this.ownerDocument),
             r0:[Math.round(r0.x),Math.round(r0.y),Math.round(r0.width),Math.round(r0.height)]}};
    }`;
    const v = (await this.callOnNode(backend, fn, sess).catch(() => null)) as { ok?: boolean; x?: number; y?: number; rx?: number; ry?: number; sx?: number; sy?: number; blocker?: string | null; blockerPt?: [number, number] | null; cands?: Array<[number, number]>; dbg?: unknown } | null;
    // ── LE NAVIGATEUR TRANCHE CE QUE JS NE PEUT PAS VOIR ──
    // `elementFromPoint` ne descend pas dans un shadow root FERMÉ : `shadowRoot`
    // y est `null`, et le retargeting rend un ancêtre du document (`body` chez
    // Cloudflare Turnstile) — la cible paraît « recouverte » alors qu'elle est
    // parfaitement visible et cliquable. Mesuré : `visibility:visible`,
    // `pointer-events:auto`, opacité 1, et pourtant hit = BODY.
    // `DOM.getNodeForLocation` attend des coordonnées DOCUMENT (viewport + scrollX/Y) !
    // Il perce les shadow fermés et rend le vrai nœud. Repli STRICT : le chemin JS
    // reste l'autorité, on ne consulte le navigateur que sur un refus, et on n'accepte
    // que si le nœud touché EST la cible (ou vit dedans). Aucune connaissance d'un site en dur.
    if (v && v.ok !== true && Array.isArray(v.cands)) {
      const sx = Number.isFinite(v.sx) ? (v.sx as number) : 0;
      const sy = Number.isFinite(v.sy) ? (v.sy as number) : 0;
      for (const c of v.cands) {
        const cx = Array.isArray(c) ? c[0] : NaN;
        const cy = Array.isArray(c) ? c[1] : NaN;
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
        const nf = (await this.via(sess)('DOM.getNodeForLocation', {
          x: Math.round(cx + sx), y: Math.round(cy + sy), includeUserAgentShadowDOM: true,
        }).catch(() => null)) as { backendNodeId?: number } | null;
        const hb = nf?.backendNodeId;
        if (typeof hb !== 'number') continue;
        if (!(await this.nodeEnglobe(backend, hb, sess))) continue;
        if (process.env.CYCLADE_GEO_DEBUG) console.log(`[geo] repli navigateur : (${Math.round(cx)},${Math.round(cy)}) touche ${hb} = la cible ${backend} — accepté (JS voyait « ${v.blocker} »)`);
        v.ok = true; v.x = cx; v.y = cy;
        break;
      }
    }
    if (process.env.CYCLADE_GEO_DEBUG && v && v.ok !== true) {
      console.log(`[geo] REFUS local backend=${backend} sess=${sess ? sess.slice(0, 8) : 'main'} blocker=${v.blocker} pt=${JSON.stringify(v.blockerPt)} dbg=${JSON.stringify(v.dbg)}`);
      if (v.blockerPt) {
        const [bx, by] = v.blockerPt;
        const nf = (await this.via(sess)('DOM.getNodeForLocation', { x: Math.round(bx), y: Math.round(by), includeUserAgentShadowDOM: true }).catch((e: Error) => ({ err: e.message }))) as { backendNodeId?: number; err?: string };
        console.log(`[geo] getNodeForLocation(session du noeud, ${Math.round(bx)},${Math.round(by)}) -> ${JSON.stringify(nf)} | cible=${backend}`);
      }
    }
    if (process.env.CYCLADE_GEO_DEBUG && v === null) console.log(`[geo] callOnNode NUL backend=${backend} sess=${sess ? sess.slice(0, 8) : 'main'} (script en erreur ou noeud disparu)`);
    if (v && v.ok === true && typeof v.x === 'number' && typeof v.y === 'number') {
      // local → racine-de-cible : delta quads (frames same-process, même
      // cross-origine) — nul pour un nœud du frame racine.
      const [fdx, fdy] = await this.frameDelta(backend, v.rx ?? 0, v.ry ?? 0, sess);
      v.x += fdx;
      v.y += fdy;
      if (process.env.CYCLADE_GEO_DEBUG) {
        console.log(`[geo] backend=${backend} sess=${sess ? sess.slice(0, 8) : 'main'} local=(${Math.round(v.x - fdx)},${Math.round(v.y - fdy)}) rect0=(${Math.round(v.rx ?? -1)},${Math.round(v.ry ?? -1)}) frameDelta=(${Math.round(fdx)},${Math.round(fdy)})`);
      }
      if (!sess) return { ok: true, x: v.x, y: v.y };
      // OOPIF : le hit-test ci-dessus est LOCAL à l'iframe (il ne voit pas une
      // modale du parent posée PAR-DESSUS l'iframe). Double vérification : au
      // point converti en viewport principal, le document PARENT doit toucher
      // l'<iframe> hôte — sinon quelque chose du parent recouvre, et on le nomme.
      const [ox, oy] = await this.oopifOffset(sess);
      const gx = v.x + ox;
      const gy = v.y + oy;
      // ── LA MÊME CÉCITÉ, UN ÉTAGE PLUS HAUT ──
      // Le contrôle ci-dessous exige que le document PARENT touche l'<iframe>
      // hôte. Or un widget monté dans un shadow root FERMÉ (Turnstile pose un
      // <div> hôte dont le shadow contient l'iframe) ne rendra JAMAIS 'IFRAME'
      // à `elementFromPoint` : le retargeting rend le div hôte, et un point
      // parfaitement bon passait pour « recouvert par div ».
      // On demande donc d'abord au MOTEUR : son hit-test perce les shadow
      // fermés ET traverse les OOPIF, en rendant le frame du nœud touché. Si
      // ce frame EST celui de notre cible, le point tombe bien chez nous —
      // c'est la seule question qui compte, et elle ne dépend d'aucun tagName.
      const monFrame = this.oopif.get(sess) ?? null;
      const ms = (await this.evaluate('[scrollX||0,scrollY||0]').catch(() => [0, 0])) as [number, number];
      const nfp = (await this.send('DOM.getNodeForLocation', {
        x: Math.round(gx + (ms?.[0] ?? 0)), y: Math.round(gy + (ms?.[1] ?? 0)), includeUserAgentShadowDOM: true,
      }).catch(() => null)) as { backendNodeId?: number; frameId?: string } | null;
      if (process.env.CYCLADE_GEO_DEBUG) {
        console.log(`[geo] oopifOffset=(${Math.round(ox)},${Math.round(oy)}) -> global=(${Math.round(gx)},${Math.round(gy)}) | moteur -> ${JSON.stringify(nfp)} | monFrame=${monFrame}`);
      }
      // Le point tombe-t-il SUR NOTRE CHEMIN ? On remonte la chaîne des frames
      // hôtes : soit le moteur trouve le point dans NOTRE frame, soit il le
      // trouve dans un frame HÔTE, sur l'élément même qui mène jusqu'à nous
      // (l'<iframe> qui nous porte, ou le shadow host qui l'enveloppe). Dans
      // les deux cas rien d'extérieur ne recouvre : c'est notre propre pile.
      // Un vrai recouvrement (modale du parent) donne au contraire un nœud
      // ÉTRANGER à cette chaîne — et reste donc refusé.
      if (nfp?.frameId && typeof nfp.backendNodeId === 'number') {
        let curSess: string | null = sess;
        for (let d = 0; d < 5 && curSess; d++) {
          if (this.oopif.get(curSess) === nfp.frameId) return { ok: true, x: gx, y: gy };
          const own = this.oopifOwnerCache.get(curSess);
          if (!own) break;
          const surLeChemin =
            (await this.nodeEnglobe(nfp.backendNodeId, own.owner, own.ownerSess)) ||
            (await this.nodeEnglobe(own.owner, nfp.backendNodeId, own.ownerSess));
          if (surLeChemin) return { ok: true, x: gx, y: gy };
          curSess = own.ownerSess;
        }
      }
      const over = (await this.evaluate(
        `(() => { const h = document.elementFromPoint(${gx}, ${gy}); if (!h) return null;` +
          ` if (h.tagName === 'IFRAME') return { iframe: true };` +
          ` const id = h.id ? '#' + h.id : ''; const cls = (typeof h.className === 'string' && h.className) ? '.' + h.className.split(/\\s+/).filter(Boolean).slice(0, 2).join('.') : '';` +
          ` return { iframe: false, blocker: (h.tagName || '?').toLowerCase() + id + cls }; })()`,
      ).catch(() => null)) as { iframe?: boolean; blocker?: string } | null;
      if (process.env.CYCLADE_GEO_DEBUG) console.log(`[geo] elementFromPoint(parent) -> ${JSON.stringify(over).slice(0, 160)}`);
      if (over && over.iframe === false) return { ok: false, blocker: over.blocker ?? null, blockerBackends: await this.backendChainAt(gx, gy) };
      return { ok: true, x: gx, y: gy };
    }
    let blockerBackends: number[] = [];
    if (v?.blockerPt) {
      const [bx, by] = v.blockerPt;
      const [fdx, fdy] = await this.frameDelta(backend, v.rx ?? 0, v.ry ?? 0, sess);
      const [ox, oy] = sess ? await this.oopifOffset(sess) : [0, 0];
      // Résolu ICI (même scroll que la détection) — pas plus tard dans le
      // catch, où un scroll intercalé décalerait le point.
      blockerBackends = await this.backendChainAt(bx + fdx + ox, by + fdy + oy);
    }
    return { ok: false, blocker: v?.blocker ?? null, blockerBackends };
  }


  /**
   * AMENER À LA MOLETTE ce que `scrollIntoView` n'amène pas. Mesuré le 30/11
   * sur le calendrier d'Omio (une colonne de mois qui défile) : le 10 janvier
   * existait, deux mois plus bas, et « reste hors de la vue même en défilant »
   * — alors qu'un coup de molette sur le calendrier l'amenait. On fait donc ce
   * que fait la main : la molette, posée sur ce qui ROGNE la cible, dans sa
   * direction, jusqu'à ce qu'elle soit dans la fenêtre de son conteneur.
   */
  private async moletteVers(backend: number): Promise<void> {
    for (let i = 0; i < 10; i++) {
      const m = (await this.callOnNode(
        backend,
        `function(orig){
          const el=(orig&&orig.nodeType===3)?orig.parentElement:this; if(!el||!el.getBoundingClientRect) return null;
          const r=el.getBoundingClientRect(); if(!(r.width>0&&r.height>0)) return null;
          const up=(n)=>n?(n.parentElement||(n.getRootNode&&n.getRootNode().host)||null):null;
          let p=up(el),b=null;
          while(p){const cs=getComputedStyle(p); if(/(auto|scroll|hidden|clip)/.test(cs.overflowY+' '+cs.overflowX)){const q=p.getBoundingClientRect(); if(q.width>0&&q.height>0&&(p.scrollHeight>p.clientHeight+2||p.scrollWidth>p.clientWidth+2)){b=q;break;}} p=up(p);}
          const l=Math.max(0,b?b.left:0),t=Math.max(0,b?b.top:0),ri=Math.min(innerWidth,b?b.right:innerWidth),bo=Math.min(innerHeight,b?b.bottom:innerHeight);
          return [r.x+r.width/2,r.y+r.height/2,(l+ri)/2,(t+bo)/2,l,t,ri,bo];
        }`,
      ).catch(() => null)) as number[] | null;
      if (!Array.isArray(m)) return;
      const [cx, cy, px, py, l, t, r, b] = m;
      if (!(r > l && b > t)) return;
      if (cy >= t + 6 && cy <= b - 6 && cx >= l + 2 && cx <= r - 2) return; // elle est dans sa fenêtre
      const borne = (v: number, max: number): number => Math.max(-max, Math.min(max, v));
      const dy = borne(cy - py, Math.max(120, (b - t) * 0.8));
      const dx = borne(cx - px, Math.max(120, (r - l) * 0.8));
      const horizontal = (cx < l + 2 || cx > r - 2) && !(cy < t + 6 || cy > b - 6);
      await this.dispatchMouse('mouseWheel', px, py, { deltaX: horizontal ? dx : 0, deltaY: horizontal ? 0 : dy }).catch(() => {});
      await sleep(140);
    }
  }

  private viaLibelle = false;
  /** Le dernier clic est-il passé par le libellé d'un contrôle caché ? (lu une fois, puis oublié.) */
  prendreViaLibelle(): boolean { const v = this.viaLibelle; this.viaLibelle = false; return v; }

  /**
   * POSÉ HORS DE LA PAGE — un contrôle que personne ne peut cliquer.
   *
   * Mesuré le 01/12 sur le simulateur d'impôt sur le revenu (impots.gouv.fr) :
   * son bouton « Valider » est un vrai `<input type="button">`, placé à
   * `left: -10000px`, et rien n'y est attaché — un vestige. Le VRAI lanceur
   * est un lien-image tout en bas du formulaire. La carte montrait « Valider »
   * comme L'action de la page ; trois essais sur trois s'y sont arrêtés, dix
   * clics refusés chacun, chacun après trois secondes d'attente, avec un
   * conseil hors sujet (« une liste de suggestions se referme… »).
   *
   * (Essayé puis RETIRÉ le même jour : l'activer au clavier, comme le ferait
   * un lecteur d'écran. Sur ce site le bouton est mort ; rien n'a prouvé que
   * ce geste serve ailleurs. Ce qui a servi : dire la vérité, tout de suite.)
   *
   * Vrai quand la boîte du nœud est entièrement à gauche ou au-dessus de
   * l'origine du document : aucun défilement ne l'amène.
   */
  private async horsDeLaPage(backend: number, sess?: string | null): Promise<boolean> {
    const v = await this.callOnNode(
      backend,
      `function(orig){
        let r; if(orig&&orig.nodeType===3){const g=document.createRange();g.selectNode(orig);r=g.getBoundingClientRect();}else{r=this.getBoundingClientRect();}
        return r.width>0&&r.height>0&&((r.right+scrollX)<=0||(r.bottom+scrollY)<=0);
      }`,
      sess,
    ).catch(() => false);
    return v === true;
  }

  /**
   * UNE CASE CACHÉE SE COCHE PAR SON LIBELLÉ.
   *
   * Mesuré le 01/12 sur huit vrais sites à filtres : la moitié du web dessine
   * ses cases et ses boutons radio. Le vrai `<input>` est rangé hors de l'écran
   * (`left: -9999px`) ou réduit à rien, et ce que l'on voit — et que l'on
   * clique — est son `<label>`. L'IA vise la case (c'est elle, le contrôle, dans
   * la carte) ; le moteur ne trouvait aucun point où cliquer : 34 refus en 24
   * essais, 22 sur le seul PubMed, et autant de filtres jamais posés.
   *
   * Le navigateur transmet l'activation d'un libellé à son contrôle : c'est une
   * garantie de la plateforme, pas une astuce. On clique donc le libellé
   * VISIBLE associé (`input.labels`), quand il y en a un. Rend son nœud, ou null.
   */
  private async libelleVisible(backend: number, sess?: string | null): Promise<number | null> {
    try {
      const objectId = await this.resolveObject(backend, sess);
      const r = (await this.via(sess)('Runtime.callFunctionOn', {
        objectId,
        returnByValue: false,
        functionDeclaration: `function(){
          const el=this; if(!el||el.nodeType!==1) return null;
          const voit=(x)=>{ if(!x||x===el) return false; const r=x.getBoundingClientRect(); if(!(r.width>0&&r.height>0)) return false;
            const cs=getComputedStyle(x); if(cs.visibility!=='visible'||cs.display==='none') return false;
            return (r.right+scrollX)>0&&(r.bottom+scrollY)>0; };
          const ls=[...(el.labels||[])];
          const parent=el.closest&&el.closest('label'); if(parent&&ls.indexOf(parent)<0) ls.push(parent);
          return ls.find(voit)||null;
        }`,
      })) as { result?: { objectId?: string; subtype?: string } };
      const oid = r?.result?.objectId;
      if (!oid || r.result?.subtype === 'null') return null;
      const d = (await this.via(sess)('DOM.describeNode', { objectId: oid })) as { node?: { backendNodeId?: number } };
      const b = d?.node?.backendNodeId;
      return typeof b === 'number' && b !== backend ? b : null;
    } catch { return null; }
  }

  /**
   * DANS UN PANNEAU FERMÉ. Un tiroir de filtres, un menu latéral : ses contrôles
   * existent, portent un nom, et sont rangés hors de l'écran tant qu'on ne l'a
   * pas ouvert. Dire d'eux « ce n'est pas celui que la page montre » (mon message
   * du matin, écrit pour un bouton mort) envoyait l'IA chercher ailleurs ce
   * qu'il suffisait d'ouvrir. On reconnaît le panneau à ce qu'un ANCÊTRE du
   * contrôle est lui aussi tout entier hors de la page, avec plusieurs contrôles
   * dedans. Rend le bouton qui l'ouvre quand la page le déclare (`aria-controls`),
   * sinon `'panneau'` ; `null` : ce n'est pas un panneau.
   */
  private async panneauFerme(backend: number, sess?: string | null): Promise<{ ouvreur: number | null; nom: string } | null> {
    try {
      const objectId = await this.resolveObject(backend, sess);
      const r = (await this.via(sess)('Runtime.callFunctionOn', {
        objectId,
        returnByValue: false,
        functionDeclaration: `function(){
          const el=this; if(!el||el.nodeType!==1) return null;
          const large=document.documentElement.clientWidth, defileX=document.documentElement.scrollWidth>large+4;
          const hors=(x)=>{ const r=x.getBoundingClientRect(); if(!(r.width>0&&r.height>0)) return false;
            return (r.right+scrollX)<=0 || (r.bottom+scrollY)<=0 || (!defileX && r.left>=large); };
          const up=(n)=>n?(n.parentElement||(n.getRootNode&&n.getRootNode().host)||null):null;
          let pan=null;
          for(let p=up(el); p&&p!==document.body&&p!==document.documentElement; p=up(p)){
            if(hors(p) && p.querySelectorAll('input,button,select,textarea,a[href],[role=checkbox],[role=radio],[role=option]').length>=3) pan=p;
          }
          if(!pan) return null;
          const vu=(x)=>{ const r=x.getBoundingClientRect(); return r.width>0&&r.height>0&&!hors(x)&&getComputedStyle(x).visibility==='visible'; };
          const ids=[]; for(let p=el; p&&p!==document.body; p=p.parentElement){ if(p.id) ids.push(p.id); if(p===pan) break; }
          for(const id of ids){
            const o=[...document.querySelectorAll('[aria-controls]')].find((b)=>(b.getAttribute('aria-controls')||'').split(/\\s+/).indexOf(id)>=0 && vu(b) && b.getAttribute('aria-expanded')!=='true' && !pan.contains(b));
            if(o) return o;
          }
          return 'panneau';
        }`,
      })) as { result?: { objectId?: string; subtype?: string; value?: unknown } };
      if (r?.result?.value === 'panneau') return { ouvreur: null, nom: '' };
      const oid = r?.result?.objectId;
      if (!oid || r.result?.subtype === 'null') return null;
      const d = (await this.via(sess)('DOM.describeNode', { objectId: oid })) as { node?: { backendNodeId?: number } };
      const nom = (await this.via(sess)('Runtime.callFunctionOn', { objectId: oid, returnByValue: true, functionDeclaration: "function(){return (this.getAttribute('aria-label')||this.innerText||this.value||'').replace(/\\s+/g,' ').trim().slice(0,40);}" }).catch(() => null)) as { result?: { value?: string } } | null;
      const b = d?.node?.backendNodeId;
      return typeof b === 'number' ? { ouvreur: b, nom: String(nom?.result?.value ?? '') } : { ouvreur: null, nom: '' };
    } catch { return null; }
  }
  private panneauOuvert: string | null = null;
  /** Le panneau que le dernier clic a dû ouvrir d'abord (lu une fois, puis oublié). */
  prendrePanneauOuvert(): string | null { const v = this.panneauOuvert; this.panneauOuvert = null; return v; }

  async clickNode(ref: NodeRef, etape: 'direct' | 'libelle' | 'panneau' = 'direct'): Promise<void> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    const parLibelle = etape === 'libelle';
    let center = await this.bringIntoView(backend, sess);
    if (!center && !sess) {
      await this.moletteVers(backend);
      center = await this.bringIntoView(backend, sess);
    }
    if (!center) {
      // Une case ou un bouton radio DESSINÉ : on clique ce que l'on voit, son libellé.
      const libelle = parLibelle ? null : await this.libelleVisible(backend, sess);
      if (libelle != null) { this.viaLibelle = true; return this.clickNode(mkRef(libelle, sess ?? null), 'libelle'); }
      // Dans un panneau fermé : on l'ouvre par le bouton que la page déclare, puis on reprend — une fois.
      const pan = etape === 'direct' ? await this.panneauFerme(backend, sess) : null;
      if (pan) {
        if (pan.ouvreur == null) throw new Error(PANNEAU_FERME);
        await this.clickNode(mkRef(pan.ouvreur, sess ?? null), 'panneau');
        await sleep(450);
        this.panneauOuvert = pan.nom || 'le panneau';
        return this.clickNode(ref, 'panneau');
      }
      if (await this.horsDeLaPage(backend, sess)) throw new Error(HORS_DE_LA_PAGE);
      throw new Error("l'élément n'est plus affiché, ou reste hors de la vue même en défilant — une liste de suggestions ou un menu se REFERME entre deux programmes : rouvre-le et choisis dans le MÊME programme, ou re-cherche la cible (find), ou utilise reveal");
    }
    // Point vérifié au pixel : le point cliqué EST le point hit-testé.
    let pt = await this.verifiedPoint(backend, sess);
    if (!pt.ok) {
      // Récupération automatique : la cause n°1 d'un « recouvert » est un
      // bandeau STICKY (header/nav/footer) qui chevauche la cible arrivée en bord
      // d'écran. On re-centre (X + Y), puis si un bandeau fixed/sticky bloque encore,
      // on décale le scroll de sa hauteur/largeur exacte + 24 px.
      await this.callOnNode(backend, "function(){try{this.scrollIntoView({block:'center',inline:'center',behavior:'instant'})}catch{this.scrollIntoView({block:'center',inline:'center'})}}", sess).catch(() => {});
      await this.scrollAncestorsXY(backend, sess);
      await sleep(80);
      pt = await this.verifiedPoint(backend, sess);
      if (!pt.ok && pt.blocker) {
        const nudged = await this.callOnNode(
          backend,
          `function(orig){
            const el=(orig&&orig.nodeType===3)?orig.parentElement:this;
            if(!el||!el.getBoundingClientRect) return false;
            const r=el.getBoundingClientRect();
            const cx=r.left+r.width/2, cy=r.top+r.height/2;
            const up=(n)=>n?(n.parentElement||(n.getRootNode&&n.getRootNode().host)||null):null;
            let hit=document.elementFromPoint(cx,cy);
            while(hit&&hit.shadowRoot){const inn=hit.shadowRoot.elementFromPoint(cx,cy);if(!inn||inn===hit)break;hit=inn;}
            let bar=null;
            for(let k=0;hit&&k<16;k++,hit=up(hit)){
              const pos=getComputedStyle(hit).position;
              if(pos==='fixed'||pos==='sticky'){bar=hit;break;}
            }
            if(!bar) return false;
            const br=bar.getBoundingClientRect();
            // Si la cible vit dans un conteneur scrollable (modale/tiroir), décaler CE conteneur en priorité !
            let scroller=null;
            for(let p=up(el);p&&p!==document.body&&p!==document.documentElement;p=up(p)){
              const cs=getComputedStyle(p);
              if(/auto|scroll|overlay/i.test(cs.overflowY)&&p.scrollHeight>p.clientHeight+4){scroller=p;break;}
            }
            if(br.height<innerHeight*0.45){
              const dy = br.top<innerHeight*0.5 ? -(br.bottom+24) : (innerHeight-br.top)+24;
              if(scroller) scroller.scrollTo({top: scroller.scrollTop + dy, behavior: 'instant'}); else window.scrollBy({left: 0, top: dy, behavior: 'instant'});
              return true;
            }
            if(br.width<innerWidth*0.45){
              const dx = br.left<innerWidth*0.5 ? -(br.right+24) : (innerWidth-br.left)+24;
              if(scroller) scroller.scrollTo({left: scroller.scrollLeft + dx, behavior: 'instant'}); else window.scrollBy({left: dx, top: 0, behavior: 'instant'});
              return true;
            }
            return false;
          }`,
          sess,
        ).catch(() => false);
        if (nudged === true) {
          await sleep(80);
          pt = await this.verifiedPoint(backend, sess);
        }
      }
    }
    if (!pt.ok && !parLibelle) {
      // (recouverte par son propre habillage — une question dont les réponses sont dessinées : le libellé, encore.)
      const libelle = await this.libelleVisible(backend, sess);
      if (libelle != null) { this.viaLibelle = true; return this.clickNode(mkRef(libelle, sess ?? null), 'libelle'); }
    }
    if (!pt.ok) {
      const msg = pt.blocker
        ? `élément recouvert par ${pt.blocker} à son emplacement — c'est LUI qui reçoit le clic. Ferme-le (Escape), ou si c'est le vrai contrôle, cible-le.`
        : 'élément sans surface cliquable à l\'écran (taille nulle ou invisible)';
      throw new BlockedClickError(msg, pt.blocker ? (pt.blockerBackends ?? []) : []);
    }
    let { x, y } = pt;
    await this.showCursorAt(x, y, true);
    await this.dispatchMouse('mouseMoved', x, y);

    // ── DERNIÈRE VÉRIFICATION, JUSTE AVANT D'APPUYER ──
    // Entre le hit-test et la pression il y a plusieurs allers-retours CDP.
    // Une page vivante bouge pendant ce laps : Google insère « Résultats
    // pour… / Essayez avec l'orthographe » APRÈS avoir rendu ses résultats,
    // une image sans dimensions se charge, une bannière s'ouvre — et tout
    // ce qui suit descend. On pressait alors à l'ancien point, c'est-à-dire
    // systématiquement quelques dizaines de pixels au-dessus de la cible :
    // le clic tombait sous le lien, dans le texte de description.
    // Re-vérifier ici coûte un aller-retour et supprime la classe entière
    // de ces ratés.
    let again = await this.verifiedPoint(backend, sess);
    if (!again.ok) {
      const why = again.blocker
        ? `la page a bougé pendant le clic et ${again.blocker} est passé devant la cible`
        : "la page a bougé pendant le clic et la cible n'a plus de surface visible";
      throw new BlockedClickError(why, again.blocker ? (again.blockerBackends ?? []) : []);
    }
    if (pointDrifted({ x, y }, again)) {
      // La cible glisse (animation d'entrée CMP/tiroir ou décalage de mise en page) :
      // attendre jusqu'à 3 brefs battements (~135 ms max) que ses coordonnées se stabilisent avant d'appuyer.
      x = again.x; y = again.y;
      for (let settleTry = 0; settleTry < 3; settleTry++) {
        await sleep(45);
        const nextPt = await this.verifiedPoint(backend, sess);
        if (!nextPt.ok) {
          const why = nextPt.blocker
            ? `la page a bougé pendant le clic et ${nextPt.blocker} est passé devant la cible`
            : "la page a bougé pendant le clic et la cible n'a plus de surface visible";
          throw new BlockedClickError(why, nextPt.blocker ? (nextPt.blockerBackends ?? []) : []);
        }
        const stillMoving = pointDrifted({ x, y }, nextPt);
        x = nextPt.x; y = nextPt.y;
        if (!stillMoving) break;
      }
      await this.showCursorAt(x, y, false);
      await this.dispatchMouse('mouseMoved', x, y);
    }

    await this.dispatchMouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
    // Un court intervalle press→release : certains handlers (et la synthèse
    // du `click` par Chromium) sont sensibles à un press/release instantané.
    await sleep(20);
    await this.dispatchMouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 });
  }

  /** Clic à des COORDONNÉES viewport (px CSS) — la main PIXEL, pour les
   * surfaces sans nœuds (canvas : éditeurs graphiques, cartes). Même chemin
   * d'entrée natif que clickNode, même curseur visible. */
  async clickAtPoint(x: number, y: number, opts: { double?: boolean } = {}): Promise<void> {
    await this.showCursorAt(x, y, true);
    await this.dispatchMouse('mouseMoved', x, y);
    const clicks = opts.double ? 2 : 1;
    for (let c = 1; c <= clicks; c++) {
      await this.dispatchMouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: c });
      await sleep(20);
      await this.dispatchMouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: c });
      if (c < clicks) await sleep(60);
    }
  }

  /** Glisser PIXEL : press → déplacements progressifs → release (les handlers
   * pointermove/dragover ratent un saut direct — même rampe que dragDropNode). */
  async dragAtPoints(fx: number, fy: number, tx: number, ty: number): Promise<void> {
    await this.showCursorAt(fx, fy, false);
    await this.dispatchMouse('mouseMoved', fx, fy);
    await this.dispatchMouse('mousePressed', fx, fy, { button: 'left', buttons: 1, clickCount: 1 });
    const steps = 10;
    for (let i = 1; i <= steps; i++) {
      const x = fx + ((tx - fx) * i) / steps;
      const y = fy + ((ty - fy) * i) / steps;
      await this.dispatchMouse('mouseMoved', x, y, { button: 'left', buttons: 1 });
      await this.showCursorAt(x, y, false);
      await sleep(16);
    }
    await this.dispatchMouse('mouseReleased', tx, ty, { button: 'left', buttons: 0, clickCount: 1 });
  }

  /** Attend la PREMIÈRE réaction de la page (mutation DOM ou navigation),
   * jusqu'à `maxMs`. Résout true si quelque chose a bougé. C'est le complément
   * de waitSettled : settled se résout après un silence — mais le silence
   * AVANT la réaction (fetch SPA en cours) compte aussi, d'où des observations
   * trop précoces. Ici on attend explicitement que ça bouge. */
  /** Nom accessible ACTUEL d'un nœud (un appel AX partiel, bon marché) —
   * la vérité fraîche, indépendante du dernier arbre construit. */
  async accessibleName(ref: NodeRef): Promise<string | null> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    const r = (await this.via(sess)('Accessibility.getPartialAXTree', {
      backendNodeId: backend,
      fetchRelatives: false,
    })) as { nodes?: Array<{ name?: { value?: unknown } }> };
    const v = r?.nodes?.[0]?.name?.value;
    return typeof v === 'string' ? v : null;
  }

  /** Arme un compteur de réactions DANS la page (mutations DOM + scroll +
   * resize) et renvoie l'époque courante — à armer AVANT une action pour ne
   * rater aucune réaction, même immédiate (un MutationObserver posé APRÈS
   * l'action manque tout ce qui s'est produit pendant). */
  async armChangeWatch(): Promise<number> {
    // Arme le compteur dans le frame principal ET dans CHAQUE iframe
    // cross-origine (OOPIF) : le MutationObserver d'un frame ne voit JAMAIS
    // dans un autre frame (isolation de processus). Sans ça, une réaction
    // PRODUITE DANS un iframe (un menu qui s'ouvre, un panier qui se met à
    // jour) est invisible → « aucun changement » → l'IA croit son clic mort.
    // On SOMME les époques de tous les frames : n'importe quelle mutation, où
    // qu'elle soit, fait bouger le total.
    const main = await this.evaluate(CHANGE_WATCH_EXPR);
    if (typeof main !== 'number') return -1;
    let sum = main;
    for (const { sessionId } of this.oopifSessions()) {
      const v = await this.evalInSession(sessionId, CHANGE_WATCH_EXPR);
      if (typeof v === 'number') sum += v;
    }
    return sum;
  }

  /** Époque de réaction courante, SOMMÉE sur le frame principal + tous les
   * OOPIF (0 = document neuf, jamais armé). */
  async mutationEpoch(): Promise<number> {
    const main = await this.evaluate('window.__cycladeME || 0');
    if (typeof main !== 'number') return -1;
    let sum = main;
    for (const { sessionId } of this.oopifSessions()) {
      const v = await this.evalInSession(sessionId, 'window.__cycladeME || 0');
      if (typeof v === 'number') sum += v;
    }
    return sum;
  }

  /**
   * UN SÉLECTEUR CSS (ou `xpath=…`) POSÉ AU NAVIGATEUR — l'écriture Playwright
   * (`page.locator('input[name=q]')`). Lecture pure : on demande au navigateur
   * QUELS éléments correspondent, rien n'est injecté dans la page. Chaque
   * élément revient par son identité (`backendNodeId`) ; s'il n'est pas un nœud
   * que l'arbre perçoit (`connu`) — un `<div>` d'habillage —, on rapporte ce
   * qu'il CONTIENT, pour le ramener aux nœuds perçus.
   */
  async cssElements(selecteur: string, connu: (backendId: number) => boolean, max = 300): Promise<Array<{ backendId: number; dedans?: number[] }>> {
    const doc = (await this.send('DOM.getDocument', { depth: 0 })) as { root?: { nodeId?: number } };
    const racine = doc.root?.nodeId;
    if (!racine) return [];
    let nodeIds: number[] = [];
    if (/^xpath=/i.test(selecteur)) {
      const q = (await this.send('DOM.performSearch', { query: selecteur.slice(6).trim() })) as { searchId?: string; resultCount?: number };
      if (q.searchId) {
        if (q.resultCount) {
          const r = (await this.send('DOM.getSearchResults', { searchId: q.searchId, fromIndex: 0, toIndex: Math.min(q.resultCount, max) })) as { nodeIds?: number[] };
          nodeIds = r.nodeIds ?? [];
        }
        this.send('DOM.discardSearchResults', { searchId: q.searchId }).catch(() => {});
      }
    } else {
      try {
        const r = (await this.send('DOM.querySelectorAll', { nodeId: racine, selector: selecteur })) as { nodeIds?: number[] };
        nodeIds = r.nodeIds ?? [];
      } catch (e) {
        const msg = String((e as Error).message || e);
        throw new Error(/syntax|valid selector|DOM Error/i.test(msg) ? "ce n'est pas un sélecteur CSS valide" : msg.slice(0, 160));
      }
    }
    nodeIds = nodeIds.filter((n) => n > 0).slice(0, max);
    type Noeud = { backendNodeId?: number; children?: Noeud[]; shadowRoots?: Noeud[]; contentDocument?: Noeud };
    const decrire = async (nodeId: number, profond: boolean): Promise<Noeud | null> => {
      try { return ((await this.send('DOM.describeNode', profond ? { nodeId, depth: -1, pierce: true } : { nodeId })) as { node?: Noeud }).node ?? null; } catch { return null; }
    };
    const out: Array<{ backendId: number; dedans?: number[] }> = [];
    let habillages = 0;
    for (let i = 0; i < nodeIds.length; i += 40) {
      const lot = nodeIds.slice(i, i + 40);
      const noeuds = await Promise.all(lot.map((n) => decrire(n, false)));
      for (let k = 0; k < lot.length; k++) {
        const b = noeuds[k]?.backendNodeId;
        if (!b) continue;
        if (connu(b)) { out.push({ backendId: b }); continue; }
        // Un élément que l'arbre ne perçoit pas lui-même : ce qu'il contient (borné).
        if (++habillages > 60) continue;
        const arbre = await decrire(lot[k], true);
        const dedans: number[] = [];
        const marche = (x: Noeud | undefined): void => {
          if (!x || dedans.length >= 3000) return;
          for (const c of [...(x.children ?? []), ...(x.shadowRoots ?? []), ...(x.contentDocument ? [x.contentDocument] : [])]) {
            if (c.backendNodeId) dedans.push(c.backendNodeId);
            marche(c);
          }
        };
        marche(arbre ?? undefined);
        out.push({ backendId: b, dedans });
      }
    }
    return out;
  }

  /** Les attributs HTML d'un élément (lecture seule) — `locator.getAttribute`. */
  async attributs(ref: NodeRef): Promise<Record<string, string>> {
    const { backendId, sessionId } = _h(ref);
    const r = (await this.via(sessionId)('DOM.describeNode', { backendNodeId: backendId })) as { node?: { attributes?: string[] } };
    const plat = r.node?.attributes ?? [];
    const out: Record<string, string> = {};
    for (let i = 0; i + 1 < plat.length; i += 2) out[plat[i].toLowerCase()] = plat[i + 1];
    return out;
  }

  /** La même époque, pour la question « la page a-t-elle bougé depuis mon
   * dernier regard ? » posée avant CHAQUE lecture : armée si elle ne l'était
   * pas, les iframes sondées EN PARALLÈLE et sans s'attarder (une iframe
   * coincée ne doit pas coûter 2,5 s à chaque lecture — elle compte pour 0). */
  async changeEpochRapide(): Promise<number> {
    // BORNÉE. Une page qui se recharge elle-même (la page d'attente d'un moteur
    // sur un profil neuf, un mur anti-robot) ne répond pas à une évaluation —
    // mesuré le 30/11 : 15 s d'attente à CHAQUE lecture, et une première
    // recherche qui dépassait son plafond. Sans réponse en une demi-seconde :
    // « je ne sais pas » (-1), et l'appelant re-perçoit sans attendre.
    let minuteur: NodeJS.Timeout | null = null;
    const main = await Promise.race([
      this.evaluate(CHANGE_WATCH_EXPR).catch(() => null),
      new Promise<null>((r) => { minuteur = setTimeout(() => r(null), 500); }),
    ]);
    if (minuteur) clearTimeout(minuteur);
    if (typeof main !== 'number') return -1;
    const autres = this.oopifSessions();
    if (!autres.length) return main;
    const vs = await Promise.all(autres.map(({ sessionId }) => this.evalInSession(sessionId, CHANGE_WATCH_EXPR, 350)));
    let sum = main;
    for (const v of vs) if (typeof v === 'number') sum += v;
    return sum;
  }

  /** Évalue une expression dans le contexte d'un OOPIF (retour par valeur).
   * Renvoie null si le frame est mort/inaccessible. */
  private async evalInSession(sessionId: string, expression: string, plafondMs = OOPIF_PROBE_MS): Promise<unknown> {
    try {
      const r = (await this.sendTo(sessionId, 'Runtime.evaluate', { expression, returnByValue: true }, plafondMs)) as { result?: { value?: unknown } };
      return r?.result?.value ?? null;
    } catch {
      return null;
    }
  }

  async waitForChange(maxMs: number): Promise<boolean> {
    const epoch0 = this.navEpoch;
    // Page AVEC iframes cross-origine : l'observer du frame principal est
    // aveugle à une réaction LENTE produite DANS un OOPIF (un fetch d'iframe
    // qui re-rend). On sonde alors l'époque SOMMÉE sur tous les frames — plus
    // coûteux, mais réservé aux pages à OOPIF (sinon : l'observer efficace).
    if (this.oopifSessions().length > 0) {
      const base = await this.mutationEpoch();
      const deadline = Date.now() + maxMs;
      for (;;) {
        if (this.navEpoch !== epoch0) return true;
        const now = await this.mutationEpoch();
        if (now >= 0 && base >= 0 && now !== base) return true;
        if (Date.now() >= deadline) return false;
        await sleep(120);
      }
    }
    const expr =
      `new Promise(r=>{const ours=(t)=>{const qc=document.getElementById('__cyclade_cursor__');return qc&&(t===qc||qc.contains(t))};` +
      `const o=new MutationObserver((muts)=>{for(const m of muts){if(!ours(m.target)){try{o.disconnect()}catch(e){}r(true);return}}});` +
      `o.observe(document.documentElement,{childList:true,subtree:true,attributes:true,characterData:true});` +
      `setTimeout(()=>{try{o.disconnect()}catch(e){}r(false)},${maxMs})})`;
    const moved = await this.evalAwait(expr).catch(() => null);
    // Une navigation pleine page détruit le contexte (evalAwait rejette) — la
    // navigation EST le changement.
    if (this.navEpoch !== epoch0) return true;
    return moved === true;
  }

  /** Désactivé par défaut (zéro empreinte DOM en headless / anti-bot ; activer uniquement en fenêtre Peek visible). */
  private visualCursorEnabled = false;

  setVisualCursorEnabled(enabled: boolean): void {
    this.visualCursorEnabled = enabled;
  }

  /** Montre le curseur Cyclade sur le centre d'un nœud (par backendId). */
  async showCursorOnBackend(backend: number, sess?: string | null): Promise<void> {
    if (!this.visualCursorEnabled) return;
    const c = await this.quadCenter(backend, sess).catch(() => null);
    if (c) await this.showCursorAt(c[0], c[1], true);
  }

  /** Injecte (une fois) un curseur Cyclade visible DANS la page et le
   * déplace en (x, y) viewport — pour que l'utilisateur VOIE où l'IA agit sur
   * le vrai navigateur. `aria-hidden` + `pointer-events:none` : invisible à
   * l'AOM, n'intercepte rien. Ré-injecté au besoin (après navigation). */
  async showCursorAt(x: number, y: number, pulse = false): Promise<void> {
    if (!this.visualCursorEnabled) return;
    const expr = `(()=>{
      let c=document.getElementById('__cyclade_cursor__');
      if(!c){
        c=document.createElement('div'); c.id='__cyclade_cursor__'; c.setAttribute('aria-hidden','true');
        c.style.cssText='position:fixed;z-index:2147483647;width:24px;height:24px;margin:-12px 0 0 -12px;'
          +'border-radius:50%;border:2px solid #F5886C;background:rgba(245,136,108,.22);pointer-events:none;'
          +'left:-100px;top:-100px;transition:left .28s cubic-bezier(.4,.1,.2,1),top .28s cubic-bezier(.4,.1,.2,1);'
          +'box-shadow:0 0 0 4px rgba(245,136,108,.18)';
        (document.body||document.documentElement).appendChild(c);
      }
      c.style.left='${Math.round(x)}px'; c.style.top='${Math.round(y)}px';
      if(${pulse}){ c.animate?.([{transform:'scale(1)',opacity:1},{transform:'scale(2.2)',opacity:0}],{duration:500,easing:'ease-out'}); }
    })()`;
    await this.evaluate(expr).catch(() => {});
  }

  /** Le nœud est-il un champ où l'on écrit ? (un <select> ou un bouton-liste, non) */
  async accepteTexteNode(ref: NodeRef): Promise<boolean> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    // (un champ DÉSACTIVÉ ne s'écrit pas : c'est l'habillage d'un autre contrôle —
    // « Start » chez Deutsche Bahn, dont le bouton posé dessus ouvre le vrai champ.)
    const v = await this.callOnNode(
      backend,
      "function(){ const t=this.tagName; if(t==='TEXTAREA') return !this.readOnly && !this.disabled; if(t==='INPUT'){ const k=String(this.type||'text').toLowerCase(); return ['text','search','email','tel','url','number','password','date','time','datetime-local','month','week',''].indexOf(k)>=0 && !this.readOnly && !this.disabled; } return this.isContentEditable===true; }",
      sess,
    ).catch(() => false);
    return v === true;
  }

  /** Focus le champ et insère `text` par le chemin d'entrée du moteur. */
  async typeTextNode(ref: NodeRef, text: string, opts: { blur?: boolean; strictOcclusion?: boolean } = {}): Promise<void> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    // CHAMP TEMPOREL NATIF (date, heure, mois, semaine) : sa valeur se POSE,
    // elle ne se tape pas. Le navigateur découpe la saisie en segments dans
    // l'ordre de la langue du système — « 2027-01-15 » tapé au clavier y
    // écrivait n'importe quoi (mesuré : « 70115-02-20 »). On passe par le
    // setter natif + _valueTracker + input/change(+blur), que React/Vue captent.
    const pose = await this.callOnNode(
      backend,
      `function(){
        const el = this;
        if (!el || el.tagName !== 'INPUT') return null;
        const t = String(el.type || '').toLowerCase();
        if (['date','time','datetime-local','month','week'].indexOf(t) < 0) return null;
        try { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch (e) {}
        try { el.focus(); } catch (e) {}
        const prev = el.value;
        const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        if (d && d.set) d.set.call(el, ${JSON.stringify(text)}); else el.value = ${JSON.stringify(text)};
        const tr = el._valueTracker; if (tr && typeof tr.setValue === 'function') tr.setValue(prev);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        if (${Boolean(opts.blur)}) { try { el.blur(); } catch (e) {} }
        return String(el.value);
      }`,
      sess,
    ).catch(() => null);
    if (typeof pose === 'string') {
      if (text !== '' && pose === '') {
        throw new Error(`le champ a refusé « ${text.slice(0, 30)} » : un champ temporel natif n'accepte que la forme de la norme (AAAA-MM-JJ, HH:MM, AAAA-MM-JJTHH:MM, AAAA-MM, AAAA-Wss).`);
      }
      return;
    }
    const center = await this.bringIntoView(backend, sess);
    let vp = await this.verifiedPoint(backend, sess);
    if (!vp.ok && vp.blocker) {
      await this.scrollAncestorsXY(backend, sess);
      await sleep(50);
      vp = await this.verifiedPoint(backend, sess);
      if (!vp.ok && opts.strictOcclusion) {
        throw new BlockedClickError(
          `champ recouvert par ${vp.blocker} — impossible de focaliser sans écarter l'obstacle`,
          vp.blockerBackends ?? [],
        );
      }
    }
    const focusPt: [number, number] | null = vp.ok ? [vp.x, vp.y] : center;
    if (focusPt) {
      const [x, y] = focusPt;
      await this.showCursorAt(x, y, true);
      await this.dispatchMouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
      await sleep(15);
      await this.dispatchMouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 });
    }
    await this.via(sess)('DOM.focus', { backendNodeId: backend }).catch(() => {});
    // Sélectionne tout : <input>/<textarea> via setSelectionRange/.select(), contenteditable via Range,
    // puis vide proprement le contenu existant pour empêcher toute concaténation (`"65 000 €" + "82000"`).
    const hadText = await this.callOnNode(
      backend,
      `function(){try{
        this.focus();
        if(this.isContentEditable){
          const prev=(this.textContent||'').trim();
          const r=document.createRange();r.selectNodeContents(this);
          const s=getSelection();s.removeAllRanges();s.addRange(r);
          return prev.length>0;
        }
        const prev=('value' in this && typeof this.value==='string') ? this.value : '';
        if(typeof this.setSelectionRange==='function'){
          try{this.setSelectionRange(0, prev.length);}catch{if(typeof this.select==='function')this.select();}
        } else if(typeof this.select==='function'){
          this.select();
        }
        return prev.length>0;
      }catch(e){return false;}}`,
      sess,
    ).catch(() => false);
    if (hadText && text !== '') {
      await this.pressKey('Backspace').catch(() => {});
      // Si la fenêtre est non-focalisée et que `Backspace` n'a pas effacé la sélection, `execCommand('selectAll'+'delete')`
      await this.callOnNode(
        backend,
        `function(){try{
          if(this.isContentEditable){
            if((this.textContent||'').length>0){try{document.execCommand('selectAll');document.execCommand('delete');}catch{}}
            return;
          }
          if('value' in this && typeof this.value==='string' && this.value.length>0){
            try{document.execCommand('selectAll');document.execCommand('delete');}catch{}
          }
        }catch{}}`,
        sess,
      ).catch(() => {});
    }
    if (text === '') {
      await this.pressKey('Delete').catch(() => {});
      await this.callOnNode(
        backend,
        `function(){try{
          if(this.isContentEditable){
            if((this.textContent||'')!==''){
              try { document.execCommand('selectAll'); document.execCommand('delete'); } catch(e){}
              if((this.textContent||'')!=='') this.textContent='';
            }
            return;
          }
          if(!('value' in this) || String(this.value)==='') return;
          const prev=this.value;
          const p=this.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
          const d=Object.getOwnPropertyDescriptor(p,'value');
          if(d&&d.set) d.set.call(this,''); else this.value='';
          const tr=this._valueTracker; if(tr&&typeof tr.setValue==='function') tr.setValue(prev);
        }catch(e){}}`,
        sess,
      ).catch(() => {});
    } else if (text.length <= 64) {
      for (const ch of text) {
        if (ch === '\n') {
          await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r' });
          await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        } else {
          const isDigit = ch >= '0' && ch <= '9';
          const isLower = ch >= 'a' && ch <= 'z';
          const isUpper = ch >= 'A' && ch <= 'Z';
          const isSpace = ch === ' ';
          const code = isDigit
            ? `Digit${ch}`
            : isLower
              ? `Key${ch.toUpperCase()}`
              : isUpper
                ? `Key${ch}`
                : isSpace
                  ? 'Space'
                  : undefined;
          // ATTENTION : seuls 0-9 (48..57), A-Z (65..90) et Space (32) partagent le même code
          // entre ASCII et Windows Virtual-Key. Les ponctuations ASCII 33..47 (`.`, `-`, `$`, `#`, `%`, `(`, `'`)
          // entrent en COLLISION avec VK_PRIOR..VK_HELP (ex: '.' = 46 = VK_DELETE → avalait les points !).
          const vk = isDigit || isSpace
            ? ch.charCodeAt(0)
            : isLower || isUpper
              ? ch.toUpperCase().charCodeAt(0)
              : undefined;
          const base = {
            key: ch,
            text: ch,
            unmodifiedText: ch,
            ...(code ? { code } : {}),
            ...(vk !== undefined ? { windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk } : {}),
          };
          await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
          await this.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: ch,
            ...(code ? { code } : {}),
            ...(vk !== undefined ? { windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk } : {}),
          });
        }
      }
    } else {
      await this.send('Input.insertText', { text });
    }
    // Notifie `change` (+ `blur` si demandé pour déclencher Publicodes / Angular updateOn:'blur' / validation RHF)
    await this.callOnNode(
      backend,
      `function(){try{
        this.dispatchEvent(new Event('change',{bubbles:true}));
        if(${Boolean(opts.blur)}) { this.blur(); }
      }catch(e){}}`,
      sess,
    ).catch(() => {});
  }

  /** Survole l'élément (menus déroulants, tooltips, états :hover). Ramène en
   * vue, bouge le pointeur réel au centre, laisse le hover s'installer. */
  async hoverNode(ref: NodeRef): Promise<void> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    const center = await this.bringIntoView(backend, sess);
    if (!center) throw new Error('élément hors de la vue — impossible de survoler');
    // FOCUS AVANT SURVOL (mesuré indispensable) : sur un WebContentsView non
    // focalisé (génération de corpus en tête sans interaction, fenêtre en
    // arrière-plan), le renderer Blink n'applique PAS l'état `:hover` d'un
    // pointeur synthétique — un méga-menu ne s'ouvre jamais. Focaliser la vue
    // testée réactive le survol. En prod (utilisateur qui regarde) la vue est
    // déjà focalisée ; l'appel est idempotent et sans effet de bord visible.
    this.transport.focus?.();
    await sleep(40); // laisser le focus s'appliquer avant d'émettre le survol
    // Même point vérifié que le clic (le centre naïf peut être à côté) ; en
    // dernier recours le centre géométrique (un hover raté est bénin).
    const pt = await this.verifiedPoint(backend, sess);
    const [x, y] = pt.ok ? [pt.x, pt.y] : center;
    await this.showCursorAt(x, y, false);
    const ix = Math.round(x * this.inputScale);
    const iy = Math.round(y * this.inputScale);
    try {
      this.transport.sendNativeMouseMove?.(Math.max(0, ix - 8), Math.max(0, iy - 8));
      this.transport.sendNativeMouseMove?.(ix, iy);
    } catch {
      /* sendInputEvent indisponible (contexte non-fenêtré / headless) : le move CDP suit */
    }
    // Filet CDP (émet aussi mousemove pour les libs JS qui l'écoutent et pilote le survol headless).
    await this.dispatchMouse('mouseMoved', x, y);
    await sleep(160);
  }

  /** Dé-survole : ramène le pointeur dans un coin neutre pour REFERMER un
   * méga-menu ouvert au survol. */
  async clearHover(): Promise<void> {
    try {
      this.transport.sendNativeMouseMove?.(2, 2);
    } catch {
      /* contexte non-fenêtré / headless */
    }
    await this.dispatchMouse('mouseMoved', 2, 2);
    await sleep(80);
  }

  /** Un vrai drag & drop d'un nœud vers un autre — press au centre source,
   * déplacements intermédiaires (les libs de DnD écoutent dragover/mousemove),
   * release au centre cible. Point vérifié (comme le clic) : le centre naïf
   * peut être à côté (poignée fine, icône dans un plus grand conteneur). */
  async dragDropNode(from: NodeRef, to: NodeRef): Promise<void> {
    const fromBackend = _h(from).backendId, toBackend = _h(to).backendId;
    const fromCenter = await this.bringIntoView(fromBackend);
    if (!fromCenter) throw new Error('source du drag hors de la vue');
    const toCenter = await this.bringIntoView(toBackend);
    if (!toCenter) throw new Error('cible du drop hors de la vue');
    const fromPt = await this.verifiedPoint(fromBackend);
    const toPt = await this.verifiedPoint(toBackend);
    const [fx, fy] = fromPt.ok ? [fromPt.x, fromPt.y] : fromCenter;
    const [tx, ty] = toPt.ok ? [toPt.x, toPt.y] : toCenter;
    await this.showCursorAt(fx, fy, false);
    await this.dispatchMouse('mouseMoved', fx, fy);
    await this.dispatchMouse('mousePressed', fx, fy, { button: 'left', buttons: 1, clickCount: 1 });
    // Déplacements progressifs : un saut direct rate les handlers dragover.
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      const x = fx + ((tx - fx) * i) / steps;
      const y = fy + ((ty - fy) * i) / steps;
      await this.dispatchMouse('mouseMoved', x, y, { button: 'left', buttons: 1 });
      await this.showCursorAt(x, y, false);
      await sleep(16);
    }
    await this.dispatchMouse('mouseReleased', tx, ty, { button: 'left', buttons: 0, clickCount: 1 });
  }

  /** Appuie une touche (Enter pour soumettre, Escape pour fermer, Tab pour
   * naviguer, flèches…). keyDown + keyUp avec les codes que Blink attend. */
  /** CURSEUR / SLIDER par VALEUR — le contrôle direct qui manquait (ArrowLeft
   * à répétition = lent et imprécis, PageDown scrolle la page). Deux chemins :
   *  • natif `<input type=range>` (soi ou descendant) → set + input/change,
   *    DÉTERMINISTE (respecte min/max/step) ;
   *  • ARIA `role=slider` (aria-valuenow/min/max) → focus puis flèches, le PAS
   *    inféré d'un premier appui, avancée bornée vers la cible (best-effort sur
   *    les échelles non-linéaires — la valeur atteinte est rapportée telle
   *    quelle, jamais un mensonge). */
  async setSliderNode(ref: NodeRef, target: number): Promise<{ ok: boolean; value: number | null; mode: string; displayed: string | null }> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    const nativeFn = `function(t){
      let range = (this.matches && this.matches('input[type=range]')) ? this : (this.querySelector && this.querySelector('input[type=range]'));
      if (range) {
        const min = parseFloat(range.min); const mn = isNaN(min)?0:min;
        const max = parseFloat(range.max); const mx = isNaN(max)?100:max;
        let v = Math.max(mn, Math.min(mx, t));
        const step = parseFloat(range.step); if(!isNaN(step)&&step>0){ v = mn + Math.round((v-mn)/step)*step; }
        const d = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value'); if(d&&d.set) d.set.call(range, String(v)); else range.value=String(v);
        range.dispatchEvent(new Event('input',{bubbles:true}));
        range.dispatchEvent(new Event('change',{bubbles:true}));
        return {mode:'native', value: parseFloat(range.value)};
      }
      const now = parseFloat(this.getAttribute('aria-valuenow'));
      const min = parseFloat(this.getAttribute('aria-valuemin'));
      const max = parseFloat(this.getAttribute('aria-valuemax'));
      if(!isNaN(now)&&!isNaN(min)&&!isNaN(max)) return {mode:'aria', now, min, max};
      return {mode:'unknown'};
    }`;
    // (chemin natif renvoie déjà value ; on lit le TEXTE affiché après coup)
    const valueTextFn = `function(){
      let r = (this.matches && this.matches('input[type=range]')) ? this : (this.querySelector && this.querySelector('input[type=range]'));
      const vt = this.getAttribute && this.getAttribute('aria-valuetext');
      if (vt) return vt;
      if (r) return r.value;
      return null;
    }`;
    const objectId = await this.resolveObject(backend, sess);
    const info = ((await this.via(sess)('Runtime.callFunctionOn', { objectId, functionDeclaration: nativeFn, arguments: [{ value: target }], returnByValue: true })) as { result?: { value?: unknown } })?.result?.value as { mode?: string; value?: number; now?: number; min?: number; max?: number } | undefined;
    const readValueText = async (): Promise<string | null> => {
      const oid = await this.resolveObject(backend, sess);
      const r = (await this.via(sess)('Runtime.callFunctionOn', { objectId: oid, functionDeclaration: valueTextFn, returnByValue: true }).catch(() => null)) as { result?: { value?: unknown } } | null;
      const v = r?.result?.value; return typeof v === 'string' ? v : null;
    };
    if (info?.mode === 'native') return { ok: true, value: typeof info.value === 'number' ? info.value : null, mode: 'native', displayed: await readValueText() };
    if (info?.mode === 'aria') {
      // Focus réel (clic au point hit-testé), puis flèches vers la cible.
      const center = await this.bringIntoView(backend, sess);
      const vp = await this.verifiedPoint(backend, sess);
      const pt = vp.ok ? [vp.x, vp.y] as [number, number] : center;
      if (pt) { await this.dispatchMouse('mousePressed', pt[0], pt[1], { button: 'left', buttons: 1, clickCount: 1 }); await sleep(12); await this.dispatchMouse('mouseReleased', pt[0], pt[1], { button: 'left', buttons: 0, clickCount: 1 }); }
      await this.via(sess)('DOM.focus', { backendNodeId: backend }).catch(() => {});
      // On lit aria-valuenow ET le nombre AFFICHÉ (aria-valuetext, ex « 30 km »)
      // en un seul aller. Beaucoup de sliders exposent un INDEX de palier en
      // valuenow (0,1,2,3…) et la vraie valeur dans valuetext — c'est CELLE-CI
      // que l'humain vise. On pilote donc sur l'affichée si elle est numérique.
      const readState = async (): Promise<{ now: number; disp: number }> => {
        const oid = await this.resolveObject(backend, sess);
        const fn = "function(){var now=parseFloat(this.getAttribute('aria-valuenow'));var vt=this.getAttribute('aria-valuetext');var disp=NaN;if(vt){var cleaned=String(vt).replace(/[\\s\\u00a0\\u202f'’]/g,'');var m=cleaned.match(/-?\\d+(?:[.,]\\d+)?/);if(m){var raw=m[0];var li=Math.max(raw.lastIndexOf('.'),raw.lastIndexOf(','));if(li>=0&&(raw.length-li-1)===3) raw=raw.replace(/[.,]/g,''); else raw=raw.replace(',','.');disp=parseFloat(raw);}}return {now:now,disp:disp};}";
        const r = (await this.via(sess)('Runtime.callFunctionOn', { objectId: oid, functionDeclaration: fn, returnByValue: true }).catch(() => null)) as { result?: { value?: { now?: number; disp?: number } } } | null;
        const v = r?.result?.value ?? {};
        const num = (x: unknown): number => (typeof x === 'number' && !Number.isNaN(x) ? x : NaN);
        return { now: num(v.now), disp: num(v.disp) };
      };
      let st = await readState();
      const trackDisp = !Number.isNaN(st.disp); // piloter sur l'AFFICHÉ ?
      const read = (s: { now: number; disp: number }): number => (trackDisp ? s.disp : s.now);
      let cur = read(st);
      // clamp uniquement en mode index brut : valuemin/max décrivent CETTE
      // échelle, pas celle du valuetext.
      const want = trackDisp ? target : Math.max(info.min ?? -Infinity, Math.min(info.max ?? Infinity, target));
      // Premier appui : infère le sens ET le pas.
      await this.pressKey(want >= cur ? 'ArrowRight' : 'ArrowLeft');
      st = await readState();
      let after = read(st);
      let step = Number.isNaN(after) || Number.isNaN(cur)
        ? (trackDisp ? 1 : Math.abs((info.max! - info.min!) / 100) || 1)
        : Math.abs(after - cur) || 1;
      if (!Number.isNaN(after)) cur = after;
      let guard = 0;
      while (Math.abs(cur - want) > step / 2 && guard < 300) {
        await this.pressKey(want > cur ? 'ArrowRight' : 'ArrowLeft');
        st = await readState();
        after = read(st);
        if (Number.isNaN(after) || after === cur) break; // butée atteinte
        // Échelle à paliers non uniformes (0,5,10,20,30,50…) : si l'appui a
        // FRANCHI la cible sans tomber dessus, on garde le palier le + proche.
        const crossed = (cur < want && after > want) || (cur > want && after < want);
        if (crossed) { if (Math.abs(after - want) < Math.abs(cur - want)) cur = after; break; }
        cur = after;
        guard += 1;
      }
      return { ok: true, value: Number.isNaN(cur) ? null : cur, mode: 'aria', displayed: await readValueText() };
    }
    return { ok: false, value: null, mode: info?.mode ?? 'unknown', displayed: null };
  }

  /** L'élément qui a le FOCUS clavier ACTUEL — lu en direct (activeElement,
   * perce les shadow roots), rendu comme {backendId, role, name}. L'agent en a
   * besoin pour vérifier une navigation au Tab / qu'un champ est prêt. */
  async activeElement(): Promise<{ backendId: number | null; role: string; name: string } | null> {
    // On récupère l'OBJET document.activeElement (perce les shadow roots), PUIS
    // son backendNodeId via DOM.describeNode — le mapping vers un id AOM devient
    // EXACT (fini le match par nom, source de confusions). Vérité LIVE : jamais
    // l'état AOM `focused` qui peut être périmé de quelques ms.
    const expr = `(()=>{let el=document.activeElement; while(el&&el.shadowRoot&&el.shadowRoot.activeElement) el=el.shadowRoot.activeElement; return (el&&el!==document.body&&el!==document.documentElement)?el:null;})()`;
    const r = (await this.send('Runtime.evaluate', { expression: expr, returnByValue: false }).catch(() => null)) as { result?: { objectId?: string; subtype?: string } } | null;
    const objectId = r?.result?.objectId;
    if (!objectId) return null;
    let backendId: number | null = null;
    try {
      const d = (await this.send('DOM.describeNode', { objectId })) as { node?: { backendNodeId?: number } };
      if (typeof d?.node?.backendNodeId === 'number') backendId = d.node.backendNodeId;
    } catch { /* pas grave, on garde role/name */ }
    // Rôle/nom lus DIRECTEMENT sur l'objet déjà résolu (un seul round-trip).
    const info = ((await this.send('Runtime.callFunctionOn', { objectId, functionDeclaration: `function(){const el=this;const role=el.getAttribute&&el.getAttribute('role')||el.tagName.toLowerCase();const name=(el.getAttribute&&(el.getAttribute('aria-label')||el.getAttribute('placeholder'))||el.textContent||el.value||'').trim().slice(0,80);return {role,name};}`, returnByValue: true }).catch(() => null)) as { result?: { value?: { role?: string; name?: string } } } | null)?.result?.value ?? null;
    return { backendId, role: info?.role ?? '', name: info?.name ?? '' };
  }

  /** Le FORMATAGE de la SÉLECTION courante (queryCommandState) — pour vérifier
   * qu'un Cmd+B/Cmd+I a bien appliqué gras/italique dans un éditeur riche, là où
   * le texte brut ne le dit pas. + le texte sélectionné (borné). */
  async selectionStyle(): Promise<{ bold: boolean; italic: boolean; underline: boolean; strike: boolean; text: string } | null> {
    const expr = `(()=>{try{
      const sel=getSelection();const text=sel?sel.toString():'';
      const q=(c)=>{try{return document.queryCommandState(c)}catch(e){return false}};
      return {bold:q('bold'),italic:q('italic'),underline:q('underline'),strike:q('strikeThrough'),text:(text||'').slice(0,120)};
    }catch(e){return null}})()`;
    const r = (await this.evaluate(expr).catch(() => null)) as { bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; text?: string } | null;
    if (!r) return null;
    return { bold: !!r.bold, italic: !!r.italic, underline: !!r.underline, strike: !!r.strike, text: r.text ?? '' };
  }

  async pressKey(key: string): Promise<void> {
    // COMBO modificateur : « Cmd+A », « Ctrl+C », « Shift+Tab », « Cmd+Shift+T ».
    // Un humain fait tout ça (tout sélectionner, copier, coller, réordonner) —
    // l'IA aussi. Le dernier segment est la touche, les précédents les
    // modificateurs (bitmask CDP : Alt=1, Ctrl=2, Meta/Cmd=4, Shift=8).
    if (/[+]/.test(key) && key.length > 1) {
      const parts = key.split('+').map((p) => p.trim()).filter(Boolean);
      const mainKey = parts.pop() as string;
      const modifiers = modificateursCdp(parts);
      const km = KEY_MAP[mainKey] ?? KEY_MAP_LOWER[mainKey.toLowerCase()];
      const single = [...mainKey].length === 1 ? mainKey : null;
      const base = km
        ? { key: km.key, code: km.code, windowsVirtualKeyCode: km.vk, nativeVirtualKeyCode: km.vk }
        : single
          ? { key: single, code: `Key${single.toUpperCase()}`, windowsVirtualKeyCode: single.toUpperCase().charCodeAt(0), nativeVirtualKeyCode: single.toUpperCase().charCodeAt(0) }
          : null;
      if (!base) throw new Error(`combo non supporté : ${key}`);
      // COMMANDE D'ÉDITION : un raccourci synthétique (Cmd+A…) ne déclenche PAS
      // à lui seul l'action du navigateur — on passe la COMMANDE explicite via
      // le canal CDP `commands` (le seul moyen fiable pour select-all/copier/
      // coller/annuler). Ctrl OU Cmd (2|4) = le modificateur « commande ».
      const cmdMod = (modifiers & (2 | 4)) !== 0;
      const shift = (modifiers & 8) !== 0;
      const kl = (single ?? '').toLowerCase();
      let editCommand: string | null = null;
      if (cmdMod) {
        if (kl === 'a') editCommand = 'selectAll';
        else if (kl === 'c') editCommand = 'copy';
        else if (kl === 'v') editCommand = 'paste';
        else if (kl === 'x') editCommand = 'cut';
        else if (kl === 'z') editCommand = shift ? 'redo' : 'undo';
        else if (kl === 'y') editCommand = 'redo';
      }
      // Avec un modificateur non-Shift, PAS de `text` (sinon on TAPE le
      // caractère au lieu de déclencher le raccourci).
      const withText = modifiers === 0 || modifiers === 8;
      const down: Record<string, unknown> = { type: withText && single ? 'keyDown' : 'rawKeyDown', modifiers, ...base, ...(withText && single ? { text: modifiers === 8 ? single.toUpperCase() : single } : {}) };
      if (editCommand) down.commands = [editCommand];
      await this.send('Input.dispatchKeyEvent', down);
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, ...base });
      return;
    }
    const k = KEY_MAP[key] ?? KEY_MAP_LOWER[key.toLowerCase()];
    if (k) {
      const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk };
      await this.send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text ? { text: k.text } : {}) });
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
      return;
    }
    // Un CARACTÈRE imprimable simple (lettre, chiffre, ponctuation) : vrai
    // keyDown+keyUp au focus courant (le finding B2).
    if ([...key].length === 1) {
      const ch = key;
      await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      return;
    }
    throw new Error(`touche non supportée: ${key} (Enter, Tab, Escape, Backspace, Delete, Arrow*, Space, un caractère, ou un combo « Cmd+A »/« Ctrl+C »)`);
  }

  /** localStorage + sessionStorage de la page — pour vérifier l'état stocké
   * (tokens, préférences, panier…). */
  async storage(): Promise<{ local: Record<string, string>; session: Record<string, string> }> {
    const dump = (await this.evaluate(
      '(()=>{const d=s=>{const o={};for(let i=0;i<s.length;i++){const k=s.key(i);o[k]=s.getItem(k)}return o};' +
        'try{return {local:d(localStorage),session:d(sessionStorage)}}catch(e){return {local:{},session:{}}}})()',
    )) as { local?: Record<string, string>; session?: Record<string, string> } | null;
    return { local: dump?.local ?? {}, session: dump?.session ?? {} };
  }

  /** Fournit des fichiers à un `<input type=file>` par le moteur (le
   * sélecteur natif est intercepté et ne s'ouvre jamais), puis émet les
   * événements input/change que le framework écoute. */
  async setFileInput(ref: NodeRef, paths: string[]): Promise<void> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    await this.via(sess)('DOM.setFileInputFiles', { files: paths, backendNodeId: backend });
    await this.callOnNode(
      backend,
      "function(){try{this.dispatchEvent(new Event('input',{bubbles:true}));this.dispatchEvent(new Event('change',{bubbles:true}));}catch(e){}}",
      sess,
    ).catch(() => {});
  }

  /** Choisit une option d'un `<select>` par valeur ou libellé, en émettant
   * les événements input/change que le framework de la page écoute. */
  /** LES OPTIONS d'une liste déroulante — la pièce qui manquait.
   *  Le moteur disait « c'est une liste : select_option {id, value:'…'} »
   *  puis ne donnait AUCUNE valeur. Un `<select>` fermé n'expose pas ses
   *  `<option>` dans l'arbre d'accessibilité, et leur texte n'est pas dans
   *  la page rendue : l'agent ne pouvait ni les lire, ni les deviner, ni les
   *  trouver avec `find`. Mesuré sur trace réelle : le tri par prix n'a
   *  jamais pu être appliqué, et toute la tâche est tombée à côté.
   *  On couvre les deux formes : le `<select>` natif, et la combobox ARIA
   *  qui pilote un listbox par `aria-controls`/`aria-owns`. */
  /** LA SONDE DU VALIDATEUR — lit l'état RÉEL d'une cible en UN aller-retour.
   *  La valeur d'un champ est une PROPRIÉTÉ, pas un attribut : l'attribut
   *  `value` garde la valeur INITIALE du HTML, jamais ce qui a été saisi.
   *  C'est le piège classique, et c'est pour ça qu'on lit dans la page. */
  /** LE MOUCHARD RÉACTIF — posé AVANT le premier script de la page.
   *
   *  Blink ne dit pas ce qu'une page FAIT. `getEventListeners` rend les
   *  écouteurs, jamais les `IntersectionObserver`, `fetch` ou `pushState` :
   *  une fois construits, ces objets ne laissent aucune trace inspectable.
   *  Le seul moyen est d'observer leur INSTALLATION.
   *
   *  FURTIVITÉ : on n'écrase aucune fonction native. On enveloppe dans un
   *  `Proxy` transparent, qui laisse passer `toString` — `String(fetch)` rend
   *  donc toujours « function fetch() { [native code] } ». Un remplacement
   *  naïf (`window.fetch = function(){…}`) serait détectable au premier test.
   *
   *  Le mouchard n'expose rien sur `window` : la récolte vit dans une propriété
   *  non énumérable, invisible à `Object.keys` et à `JSON.stringify(window)`.
   */
  private static readonly MOUCHARD_REACTIF = `(() => {
    if (window.__cycladeR__) return;
    const R = { io: [], listeners: {}, net: 0, spa: 0 };
    Object.defineProperty(window, '__cycladeR__', { value: R, enumerable: false, configurable: false });
    const y = (el) => { try { const r = el.getBoundingClientRect(); return Math.round(r.y + (window.scrollY||0)); } catch (e) { return 0; } };
    const nom = (el) => { try { return (el.tagName||'?').toLowerCase() + (el.id ? '#'+el.id : ''); } catch (e) { return '?'; } };
    const IO = window.IntersectionObserver;
    if (IO) window.IntersectionObserver = new Proxy(IO, {
      construct(T, a, nt) {
        const inst = Reflect.construct(T, a, nt);
        const brut = inst.observe.bind(inst);
        inst.observe = (el) => { try { if (R.io.length < 400) R.io.push({ cible: nom(el), y: y(el) }); } catch (e) {} return brut(el); };
        return inst;
      },
    });
    const AEL = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = new Proxy(AEL, {
      apply(T, self, a) { try { if (self instanceof Element || self === window) R.listeners[a[0]] = (R.listeners[a[0]]||0)+1; } catch (e) {} return Reflect.apply(T, self, a); },
    });
    if (window.fetch) window.fetch = new Proxy(window.fetch, { apply(T, self, a) { R.net++; return Reflect.apply(T, self, a); } });
    for (const k of ['pushState', 'replaceState']) {
      const O = history[k];
      if (O) history[k] = new Proxy(O, { apply(T, self, a) { R.spa++; return Reflect.apply(T, self, a); } });
    }
  })()`;

  /** Arme le mouchard pour TOUS les documents à venir (idempotent). */
  async armerMouchardReactif(): Promise<void> {
    // `addScriptToEvaluateOnNewDocument` exige le domaine Page actif — sans ce
    // `Page.enable`, la commande est acceptée mais le script n'est JAMAIS posé
    // (échec silencieux : la récolte reste vide sur tous les sites).
    await this.send('Page.enable').catch(() => {});
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: CdpSession.MOUCHARD_REACTIF }).catch(() => {});
  }

  /** La récolte du document courant. Rend `null` si le mouchard n'a pas pu
   *  être posé (document déjà chargé, page privilégiée) — une absence de
   *  mesure n'est PAS une page inerte, et l'appelant doit pouvoir les
   *  distinguer. */
  async recolteReactive(): Promise<{ io: Array<{ cible: string; y: number }>; listeners: Record<string, number>; net: number; spa: number } | null> {
    const v = await this.evaluate('window.__cycladeR__ ? JSON.stringify(window.__cycladeR__) : null').catch(() => null);
    if (typeof v !== 'string') return null;
    try { return JSON.parse(v); } catch { return null; }
  }

  /** La valeur du champ qui a le FOCUS — sans passer par un id. */
  async sonderFocus(): Promise<string | null> {
    const v = await this.evaluate("(()=>{const a=document.activeElement;if(!a)return null;if('value' in a && typeof a.value==='string')return a.value;return (a.textContent||'').trim();})()").catch(() => null);
    return typeof v === 'string' ? v : null;
  }

  /**
   * UN SEGMENT DE DATE (jour, mois ou année d'un champ découpé) RÉGLÉ À UNE
   * VALEUR — comme le fait une main : le focus SANS clic (un calque posé sur le
   * champ intercepte souvent la souris : « recouvert par span._fieldOverlay »),
   * les chiffres tapés un à un au clavier ; s'ils ne prennent pas, les flèches
   * depuis la valeur lue (bornées). Rend ce qui a été lu avant et après : la
   * preuve est la valeur du segment, jamais le fait d'avoir tapé.
   */
  async poserSegmentNode(ref: NodeRef, cible: number, chiffres: number): Promise<{ ok: boolean; avant: number | null; apres: number | null; mode: string }> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    const lire = async (): Promise<number | null> => {
      const v = await this.callOnNode(
        backend,
        "function(){var a=this.getAttribute&&this.getAttribute('aria-valuenow');if(a!=null&&a!==''&&!isNaN(Number(a)))return Number(a);var t=String(('value' in this&&typeof this.value==='string')?this.value:(this.textContent||'')).replace(/[^0-9]+/g,'');return t?Number(t):null;}",
        sess,
      ).catch(() => null);
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    };
    const focaliser = async (): Promise<void> => {
      await this.via(sess)('DOM.focus', { backendNodeId: backend }).catch(() => {});
      await this.callOnNode(backend, "function(){try{this.focus();if(typeof this.select==='function')this.select();}catch(e){}}", sess).catch(() => {});
      await sleep(40);
    };
    const touche = async (key: string, code: string, vk: number, text?: string): Promise<void> => {
      await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...(text ? { text, unmodifiedText: text } : {}) });
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
      await sleep(25);
    };
    const avant = await lire();
    if (avant === cible) return { ok: true, avant, apres: avant, mode: 'déjà juste' };
    // 1. Les chiffres, au clavier (deux pour le jour et le mois, quatre pour l'année).
    await focaliser();
    for (const ch of String(cible).padStart(chiffres, '0')) await touche(ch, `Digit${ch}`, 48 + Number(ch), ch);
    await sleep(80);
    let apres = await lire();
    if (apres === cible) return { ok: true, avant, apres, mode: 'au clavier' };
    // 2. Les flèches, depuis ce qui est lu (40 pas au plus) — le segment a peut-être sauté au suivant : on y revient.
    await focaliser();
    let cur = apres ?? avant;
    if (cur == null) { await touche('ArrowUp', 'ArrowUp', 38); cur = await lire(); }
    if (cur != null && cur !== cible) {
      const monter = cible > cur;
      for (let i = 0, n = Math.min(Math.abs(cible - cur), 40); i < n; i++) await touche(monter ? 'ArrowUp' : 'ArrowDown', monter ? 'ArrowUp' : 'ArrowDown', monter ? 38 : 40);
      await sleep(60);
    }
    apres = await lire();
    return { ok: apres === cible, avant, apres, mode: 'aux flèches' };
  }

  async sonderNode(ref: NodeRef, quoi: 'valeur' | 'coche' | 'deplie' | 'curseur' | 'url'): Promise<string | boolean | number | null> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    const fn = `function(){
      const el = this, q = ${JSON.stringify(quoi)};
      const root = (el.getRootNode && el.getRootNode()) || document;
      const byId = (id) => (root.getElementById ? root.getElementById(id) : null) || document.getElementById(id);
      const resolveCtrl = (n) => {
        if (!n) return n;
        if (n.tagName === 'LABEL') {
          if (n.control) return n.control;
          const f = n.getAttribute && n.getAttribute('for');
          if (f) { const t = byId(f); if (t) return t; }
          const inn = n.querySelector && n.querySelector('input,select,textarea');
          if (inn) return inn;
        }
        return n;
      };
      const ctrl = resolveCtrl(el);
      if (q === 'valeur') {
        if (ctrl.tagName === 'SELECT') {
          const o = ctrl.selectedOptions && ctrl.selectedOptions[0];
          const txt = o ? (o.textContent||o.value||'').trim() : (ctrl.value||'');
          const val = String(ctrl.value||'').trim();
          return txt || val;
        }
        if ('value' in ctrl && typeof ctrl.value === 'string') return ctrl.value;
        const ad = ctrl.getAttribute && ctrl.getAttribute('aria-activedescendant');
        if (ad) { const d = byId(ad); if (d) return (d.textContent||'').trim(); }
        return (ctrl.textContent||'').trim();
      }
      if (q === 'coche') {
        if (typeof ctrl.checked === 'boolean') return ctrl.checked;
        const a = ctrl.getAttribute && ctrl.getAttribute('aria-checked');
        if (a === 'true') return true;
        if (a === 'false') return false;
        const pr = ctrl.getAttribute && ctrl.getAttribute('aria-pressed');
        if (pr === 'true') return true;
        if (pr === 'false') return false;
        const se = ctrl.getAttribute && ctrl.getAttribute('aria-selected');
        if (se === 'true') return true;
        if (se === 'false') return false;
        return null;
      }
      if (q === 'deplie') {
        const a = ctrl.getAttribute && ctrl.getAttribute('aria-expanded');
        return a === 'true' ? true : a === 'false' ? false : null;
      }
      if (q === 'curseur') {
        const vt = ctrl.getAttribute && ctrl.getAttribute('aria-valuetext');
        if (vt) {
          const stripped = String(vt).replace(/[\\s\\u00a0\\u202f'’]/g, '').replace(',', '.');
          const m = stripped.match(/-?\\d+(?:\\.\\d+)?/);
          if (m) return Number(m[0]);
        }
        const av = ctrl.getAttribute && ctrl.getAttribute('aria-valuenow');
        if (av != null && av !== '') return Number(av);
        const rng = (ctrl.matches && ctrl.matches('input[type=range]')) ? ctrl : (ctrl.querySelector && ctrl.querySelector('input[type=range]'));
        if (rng && rng.value != null && rng.value !== '') return Number(rng.value);
        return ctrl.value != null && ctrl.value !== '' ? Number(ctrl.value) : null;
      }
      return null;
    }`;
    const v = await this.callOnNode(backend, fn, sess).catch(() => null);
    return (v === undefined ? null : v) as string | boolean | number | null;
  }

  /**
   * Proprioception au point de contact (Cyclade Hands) : lit en UN appel CDP
   * l'état DOM complet d'un contrôle (Light DOM, Shadow DOM, OOPIF) sans JAMAIS
   * passer par le vieux Blink AXTree (`Accessibility.getPartialAXTree`).
   */
  async readControlContactState(ref: NodeRef): Promise<ContactNodeState | null> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    const fn = `function(){
      const raw = this;
      if (!raw || !raw.isConnected) return null;
      const root = (raw.getRootNode && raw.getRootNode()) || document;
      const byId = (id) => (root.getElementById ? root.getElementById(id) : null) || document.getElementById(id);
      const ctrl = (raw.tagName === 'LABEL' && raw.control) ? raw.control
        : (raw.tagName === 'LABEL' && raw.getAttribute('for') && byId(raw.getAttribute('for'))) ? byId(raw.getAttribute('for'))
        : raw;
      const clean = (t) => String(t || '').replace(/[\\s\\u00a0\\u202f]+/g, ' ').trim();
      let labelledBy = '';
      const lb = ctrl.getAttribute && ctrl.getAttribute('aria-labelledby');
      if (lb) labelledBy = lb.trim().split(/\\s+/).map(id => { const n = byId(id); return n ? clean(n.textContent) : ''; }).filter(Boolean).join(' ');
      let labelFor = '';
      if (ctrl.labels && ctrl.labels.length) labelFor = [...ctrl.labels].map(l => clean(l.textContent)).filter(Boolean).join(' ');
      const ariaLabel = clean(ctrl.getAttribute && ctrl.getAttribute('aria-label'));
      const title = clean(ctrl.getAttribute && ctrl.getAttribute('title'));
      const ph = clean(ctrl.getAttribute && ctrl.getAttribute('placeholder'));
      const ownTxt = clean(ctrl.innerText || ctrl.textContent);
      const tag = ctrl.tagName || '';
      const isField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      const computedName = (isField
        ? (labelledBy || ariaLabel || labelFor || title || ph || '')
        : (labelledBy || ariaLabel || ownTxt || title || '')
      ).slice(0, 320);
      let selVal = '', selTxt = '';
      if (tag === 'SELECT') {
        selVal = String(ctrl.value || '');
        const o = ctrl.selectedOptions && ctrl.selectedOptions[0];
        selTxt = o ? clean(o.textContent || o.label || o.value) : selVal;
      }
      let checked = null;
      if (typeof ctrl.checked === 'boolean' && (tag === 'INPUT' && (ctrl.type === 'checkbox' || ctrl.type === 'radio'))) {
        checked = ctrl.checked;
      } else {
        const ac = ctrl.getAttribute && ctrl.getAttribute('aria-checked');
        if (ac === 'true') checked = true; else if (ac === 'false') checked = false;
      }
      const ae = ctrl.getAttribute && ctrl.getAttribute('aria-expanded');
      const ap = ctrl.getAttribute && ctrl.getAttribute('aria-pressed');
      const asel = ctrl.getAttribute && ctrl.getAttribute('aria-selected');
      let act = document.activeElement;
      while (act && act.shadowRoot && act.shadowRoot.activeElement) act = act.shadowRoot.activeElement;
      const val = tag === 'SELECT' ? (selTxt || selVal)
        : ('value' in ctrl && typeof ctrl.value === 'string') ? ctrl.value
        : ctrl.isContentEditable ? clean(ctrl.innerText || ctrl.textContent)
        : '';
      return {
        connected: true,
        tag,
        inputType: String(ctrl.type || '').toLowerCase(),
        role: String((ctrl.getAttribute && ctrl.getAttribute('role')) || '').toLowerCase(),
        domName: String((ctrl.getAttribute && ctrl.getAttribute('name')) || ''),
        domId: String(ctrl.id || ''),
        value: val,
        selectedValue: selVal,
        selectedText: selTxt,
        checked,
        selected: asel === 'true' ? true : asel === 'false' ? false : null,
        expanded: ae === 'true' ? true : ae === 'false' ? false : null,
        pressed: ap === 'true' ? true : ap === 'false' ? false : null,
        disabled: Boolean(ctrl.disabled || (ctrl.getAttribute && ctrl.getAttribute('aria-disabled') === 'true')),
        readOnly: Boolean(ctrl.readOnly || (ctrl.getAttribute && ctrl.getAttribute('aria-readonly') === 'true')),
        required: Boolean(ctrl.required || (ctrl.getAttribute && ctrl.getAttribute('aria-required') === 'true')),
        invalid: Boolean((ctrl.getAttribute && ctrl.getAttribute('aria-invalid') === 'true') || (typeof ctrl.validity === 'object' && ctrl.validity && !ctrl.validity.valid && ctrl.validationMessage)),
        validationMessage: String(ctrl.validationMessage || ''),
        isContentEditable: Boolean(ctrl.isContentEditable),
        focused: act === ctrl || act === raw,
        ariaValuenow: String((ctrl.getAttribute && ctrl.getAttribute('aria-valuenow')) || ''),
        ariaValuetext: String((ctrl.getAttribute && ctrl.getAttribute('aria-valuetext')) || ''),
        computedName,
        textContent: ownTxt.slice(0, 240),
      };
    }`;
    const v = await this.callOnNode(backend, fn, sess).catch(() => null);
    return v && typeof v === 'object' ? (v as ContactNodeState) : null;
  }

  async optionsOfNode(ref: NodeRef): Promise<Array<{ value: string; label: string; selected: boolean }>> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    const func = `function(){
      const clean = (t) => (t||'').replace(/\\s+/g,' ').trim().slice(0,80);
      if (this.options) {
        return [...this.options].map(o => ({ value: o.value, label: clean(o.label || o.textContent), selected: !!o.selected }));
      }
      // combobox ARIA : le listbox qu'elle pilote (perce Shadow DOM + multi-ids aria-controls)
      const sel = this.getAttribute && (this.getAttribute('aria-controls') || this.getAttribute('aria-owns'));
      const root = (this.getRootNode && this.getRootNode()) || document;
      const ids = sel ? sel.trim().split(/\\s+/) : [];
      for (const id of ids) {
        const box = (root.getElementById ? root.getElementById(id) : null) || document.getElementById(id);
        if (box) {
          const opts = [...box.querySelectorAll('[role=option]')];
          if (opts.length) {
            return opts.map(o => ({
              value: o.getAttribute('data-value') || clean(o.textContent),
              label: clean(o.textContent),
              selected: o.getAttribute('aria-selected') === 'true',
            }));
          }
        }
      }
      return [];
    }`;
    try {
      const r = await this.callOnNode(backend, func, sess);
      return Array.isArray(r) ? (r as Array<{ value: string; label: string; selected: boolean }>) : [];
    } catch { return []; }
  }

  async selectOptionNode(ref: NodeRef, value: string): Promise<void> {
    const { backendId: backend, sessionId: sess } = _h(ref);
    // MATCHING TOLÉRANT — l'IA lit « Prix : croissant » là où le site écrit
    // « Prix : Ordre croissant ». Un refus sur un mot d'écart coûte un tour
    // entier (relire la fiche, recopier le libellé exact) pour zéro gain de
    // sûreté. On essaie, dans l'ordre : la value, le libellé exact, puis le
    // libellé normalisé (casse/accents/espaces), puis l'inclusion dans les
    // DEUX sens. Ambigu (plusieurs candidats) → on refuse, comme avant.
    const func = `function(v){
      const opts=[...this.options||[]].filter(o=>!o.disabled);
      const norm=(t)=>String(t||'').toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g,'').replace(/\\s+/g,' ').trim();
      const nv=norm(v);
      let hit=opts.find(o=>o.value===v)||opts.find(o=>o.textContent.trim()===v.trim());
      if(!hit) hit=opts.find(o=>norm(o.textContent)===nv)||opts.find(o=>norm(o.value)===nv);
      // PRÉFIXE DE QUANTITÉ (universel : « 1 », « 2 », « 1 chambre », « 1 room », « 1 billet » → « 1 (€ 3 559) »)
      if(!hit){
        const qm=/^(\\d+)(?:\\s*(?:x|chambres?|rooms?|billets?|tickets?|unites?|units?|places?|adultes?|enfants?|voyageurs?|guests?|pieces?|articles?|items?))?$/.exec(nv);
        if(qm){
          const qty=qm[1];
          const rx=new RegExp('^'+qty+'(?:$|[^0-9])');
          const cand=opts.filter(o=>rx.test(norm(o.textContent)));
          if(cand.length===1) hit=cand[0];
        }
      }
      if(!hit){
        // PAR MOTS ENTIERS (Unicode-safe + jetons 1 caractère : quantités « 1 »/« 2 » et tailles « S »/« M »/« L »)
        const mots=nv.split(/[^\\p{L}\\p{N}]+/u).filter(w=>w.length>=1);
        if(mots.length){
          const part=opts.filter(o=>{
            const tm=norm(o.textContent).split(/[^\\p{L}\\p{N}]+/u).filter(Boolean);
            return mots.every(w=>tm.includes(w));
          });
          if(part.length===1) hit=part[0];
        }
      }
      if(!hit) return false;
      const prevVal = this.value;
      if (this.multiple) {
        hit.selected = true;
      } else {
        // React 16+ controlled <select> : passer par le setter natif du prototype + invalider _valueTracker !
        const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
        if (desc && desc.set) desc.set.call(this, hit.value); else this.value = hit.value;
        const tracker = this._valueTracker;
        if (tracker && typeof tracker.setValue === 'function') tracker.setValue(prevVal);
      }
      this.dispatchEvent(new Event('input',{bubbles:true}));
      this.dispatchEvent(new Event('change',{bubbles:true}));
      return true;
    }`;
    const objectId = await this.resolveObject(backend, sess);
    const r = (await this.via(sess)('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: func,
      arguments: [{ value }],
      returnByValue: true,
    })) as { result?: { value?: unknown } };
    if (r?.result?.value !== true) {
      // ERREUR-ENSEIGNANTE : donner les libellés réels + signaler si la liste attend une QUANTITÉ numérique.
      const libelles = (await this.via(sess)('Runtime.callFunctionOn', {
        objectId, functionDeclaration: `function(){ return [...this.options||[]].map(o=>o.textContent.trim()).filter(Boolean).slice(0,10); }`, returnByValue: true,
      }).catch(() => null)) as { result?: { value?: unknown } } | null;
      const dispo = Array.isArray(libelles?.result?.value) ? (libelles!.result!.value as string[]) : [];
      const estQuantite = dispo.length >= 2 && dispo.every((o) => /^\d+(?:$|[^\d])/.test(o.trim())) && !/^\d/.test(value.trim());
      const conseilQty = estQuantite
        ? ` — cette liste attend une QUANTITÉ (ex. passe '1' ou { index: 1 }), pas le nom de l'article`
        : '';
      throw new Error(dispo.length
        ? `option "${value}" introuvable — disponibles : ${dispo.map((o) => `« ${o} »`).join(' · ')}${conseilQty}`
        : `option "${value}" introuvable — ce nœud n'expose AUCUNE option : ce n'est pas une liste déroulante. `
          + `Si c'est un groupe de boutons radio ou de cases, l'option se CLIQUE directement : click {query:"${value}"}.`);
    }
  }

  // ---------------- scroll ----------------

  /** `[scrollY, innerWidth, innerHeight, scrollHeight]` — ce que le
   * scroll-reveal borné mesure. `scrollingElement`, pas `body`. */
  async scrollState(): Promise<[number, number, number, number]> {
    const v = (await this.evaluate(
      '(()=>{const e=document.scrollingElement||document.documentElement;' +
        'return [e.scrollTop, innerWidth, innerHeight, e.scrollHeight]})()',
    )) as number[] | null;
    if (!Array.isArray(v)) throw new Error('scrollState: expected array');
    return [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 0];
  }

  /** Une **vraie** molette à (x, y) — geste utilisateur authentique, les
   * IntersectionObserver et listes virtualisées réagissent. dy > 0 = bas.
   * Seul le POINT d'ancrage (x,y) passe par la conversion d'échelle — c'est
   * une position à l'écran (détermine QUEL élément scrollable est visé).
   * `deltaY` est un montant de défilement en px CSS du document, pas une
   * position : il ne se convertit pas. */
  async wheel(x: number, y: number, dy: number): Promise<void> {
    // La molette SYNTHÉTIQUE (`Input.dispatchMouseEvent(mouseWheel)`) se fait
    // ACK par le renderer APRÈS traitement des gestionnaires `wheel` — sur un
    // site à écouteurs non-passifs lourds (infinite-scroll, sticky, analytics :
    // github, sites de presse), cet ACK traîne jusqu'au plafond CDP dur (15 s),
    // gaspillant 15 s À CHAQUE scroll et gelant l'agent en prod. On la BORNE :
    // si elle n'a pas rendu la main vite, on regarde si la page a quand même
    // défilé ; sinon on défile par programme (robuste, même delta en pixels).
    // Le cas courant (wheel rapide) ne paie rien : la course sort tout de suite.
    const y0 = await this.scrollYQuiet();
    let settled = false;
    const synth = this.dispatchMouse('mouseWheel', x, y, { deltaX: 0, deltaY: dy })
      .then(() => { settled = true; })
      .catch(() => { settled = true; }); // un rejet (timeout 15 s) ne doit pas rester non-géré
    await Promise.race([synth, sleep(1500)]);
    if (!settled) {
      const y1 = await this.scrollYQuiet();
      if (Math.abs(y1 - y0) < 4) {
        await this.evaluate(`window.scrollBy(0, ${Math.round(dy)})`).catch(() => {});
      }
    }
  }

  /** Défile le conteneur scrollable RÉEL sous (x,y) — perce les shadow roots
   * ET descend dans les iframes same-process (le contenu d'un formulaire
   * legacy vit souvent dans un <iframe> : la molette au centre du viewport
   * PRINCIPAL ne le bougeait pas, et le verdict « fin de liste » lisait le
   * mauvais conteneur). Renvoie {moved, atEnd, where} pour un reveal HONNÊTE.
   * `where` nomme le conteneur (id/classe/iframe) pour lever l'ambiguïté. */
  async scrollContainerAt(x: number, y: number, dy: number): Promise<{ moved: boolean; atEnd: boolean; where: string }> {
    const probe = `(px, py, delta) => {
      const canScrollY = (n) => {
        if (!n || n.nodeType !== 1) return false;
        const st = getComputedStyle(n);
        return (n.scrollHeight - n.clientHeight) > 2 && /(auto|scroll|overlay)/.test(st.overflowY);
      };
      const scrollerFromPoint = (doc, lx, ly) => {
        let el = doc.elementFromPoint(lx, ly);
        while (el && el.shadowRoot) { const i = el.shadowRoot.elementFromPoint(lx, ly); if (!i || i === el) break; el = i; }
        if (el && el.tagName === 'IFRAME' && el.contentDocument) {
          const r = el.getBoundingClientRect();
          const inner = scrollerFromPoint(el.contentDocument, lx - r.x, ly - r.y);
          if (inner) return inner;
        }
        let n = el;
        while (n && n !== doc.scrollingElement) {
          if (canScrollY(n)) return n;
          n = n.parentElement;
        }
        return doc.scrollingElement || doc.documentElement;
      };
      const pageScroller = document.scrollingElement || document.documentElement;
      // MODALE OUVERTE (le raté apartments.com « All Filters ») : le scroll du
      // fond/page ne fait RIEN (modale position:fixed). Si un dialogue est
      // ouvert, on scrolle SON plus grand conteneur interne — pas la page.
      const dialogScroller = () => {
        const dialogs = [...document.querySelectorAll('[role=dialog],[aria-modal=true],dialog[open],.modal,.ReactModal__Content')]
          .filter((d) => { const r = d.getBoundingClientRect(); return r.width > 40 && r.height > 40 && getComputedStyle(d).visibility !== 'hidden'; });
        let best = null, bestScroll = 2;
        for (const d of dialogs) {
          const pool = [d, ...d.querySelectorAll('*')];
          for (const n of pool) {
            const s = n.scrollHeight - n.clientHeight;
            if (s > bestScroll && canScrollY(n)) { best = n; bestScroll = s; }
          }
        }
        return best;
      };
      let el = scrollerFromPoint(document, px, py);
      if (el === pageScroller) { const d = dialogScroller(); if (d) el = d; }
      const before = el.scrollTop;
      const maxTop = el.scrollHeight - el.clientHeight;
      el.scrollTop = Math.max(0, Math.min(maxTop, before + delta));
      const after = el.scrollTop;
      const tag = el === pageScroller ? 'page'
        : (el.tagName || '?').toLowerCase() + (el.id ? '#' + el.id : (typeof el.className === 'string' && el.className ? '.' + el.className.split(/\\s+/).filter(Boolean)[0] : ''));
      return { moved: Math.abs(after - before) > 1, atEnd: delta < 0 ? after <= 1 : after >= maxTop - 1, where: tag };
    }`;
    const r = (await this.evaluate(`(${probe})(${Math.round(x)}, ${Math.round(y)}, ${Math.round(dy)})`).catch(() => null)) as { moved?: boolean; atEnd?: boolean; where?: string } | null;
    return { moved: r?.moved === true, atEnd: r?.atEnd !== false, where: r?.where ?? 'page' };
  }

  /** RECTS DES ÉLÉMENTS INTERACTIFS RECOUVERTS — un SEUL aller-retour : pour
   * chaque élément interactif visible, hit-test de son centre ; si l'élément
   * du dessus n'est ni lui, ni un ancêtre, ni un descendant (un label qui
   * relaie le clic est donc épargné), il est RECOUVERT. Renvoie les rects
   * (viewport CSS px) — l'appelant les mappe aux nœuds AOM par rect.
   * Le raté apartments.com : « Amenities » sous la barre sticky. */
  async occludedRects(): Promise<Array<[number, number, number, number]>> {
    const probe = `(() => {
      const SEL='a,button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[onclick],[tabindex]';
      const out=[];
      let n=0;
      for(const el of document.querySelectorAll(SEL)){
        if(n++>700) break;
        const r=el.getBoundingClientRect();
        if(r.width<5||r.height<5) continue;
        const cx=r.x+r.width/2, cy=r.y+r.height/2;
        if(cx<0||cy<0||cx>innerWidth||cy>innerHeight) continue; // hors écran : pas jugé
        let t; try{ t=document.elementFromPoint(cx,cy); }catch(e){ continue; }
        if(!t) continue;
        // recouvert = le dessus n'est ni l'élément, ni un parent, ni un enfant
        if(t!==el && !el.contains(t) && !t.contains(el)){
          out.push([Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)]);
        }
      }
      return out;
    })()`;
    const r = (await this.evaluate(probe).catch(() => null)) as Array<[number, number, number, number]> | null;
    return Array.isArray(r) ? r : [];
  }

  /** `window.scrollY` en best-effort (0 si indisponible) — pour juger si la
   * molette synthétique a réellement défilé avant de recourir au repli. */
  private async scrollYQuiet(): Promise<number> {
    const v = await this.evaluate('window.scrollY').catch(() => 0);
    return typeof v === 'number' ? v : 0;
  }

  // ---------------- capture ----------------

  async screenshotPng(clip?: { x: number; y: number; width: number; height: number }): Promise<Uint8Array> {
    const params: Record<string, unknown> = { format: 'png' };
    if (clip) {
      // Clip en coordonnées PAGE (nos rects AOM) ; captureBeyondViewport pour
      // qu'un nœud sous le pli se capture sans scroller.
      params.clip = { ...clip, scale: 1 };
      params.captureBeyondViewport = true;
    }
    const r = (await this.send('Page.captureScreenshot', params)) as { data?: string };
    return Buffer.from(r?.data ?? '', 'base64');
  }

  /** Vignette RAPIDE et LÉGÈRE (JPEG, réduite côté GPU via `clip.scale`) —
   * pour la timeline : une capture par étape sans peser sur la vitesse de la
   * boucle (le pari « 0,36s/action » ne doit pas être sacrifié pour la revue
   * visuelle). Best-effort STRICT : bornée dans le temps ET dans les erreurs —
   * une capture ratée OU trop lente ne doit JAMAIS faire échouer ni geler
   * l'étape qu'elle documente (elle tourne sur le même canal CDP que le reste
   * de la boucle agent ; un `captureScreenshot` qui traîne bloquerait tout). */
  async screenshotThumb(maxWidth = 480, quality = 55, timeoutMs = 1200): Promise<Uint8Array | null> {
    // `capture` n'échoue JAMAIS (try/catch interne) : même « perdante » face au
    // timeout, sa promesse finira par se RÉSOUDRE (jamais rejeter) — pas
    // d'avertissement de rejet non-géré une fois la course tranchée.
    const capture = async (): Promise<Uint8Array | null> => {
      try {
        const vp = (await this.evaluate('[innerWidth,innerHeight]').catch(() => null)) as number[] | null;
        const vw = vp?.[0] ?? 0;
        const vh = vp?.[1] ?? 0;
        const scale = vw > 0 ? Math.min(1, maxWidth / vw) : 1;
        const params: Record<string, unknown> = { format: 'jpeg', quality };
        if (vw > 0 && vh > 0) params.clip = { x: 0, y: 0, width: vw, height: vh, scale };
        const r = (await this.send('Page.captureScreenshot', params)) as { data?: string };
        return r?.data ? Buffer.from(r.data, 'base64') : null;
      } catch {
        return null;
      }
    };
    let shotTimer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      shotTimer = setTimeout(() => resolve(null), timeoutMs);
      shotTimer.unref?.();
    });
    try {
      return await Promise.race([capture(), timeout]);
    } finally {
      if (shotTimer !== undefined) clearTimeout(shotTimer);
    }
  }

  /** Consommateur du flux screencast courant (null = inactif). Un SEUL flux à
   * la fois — c'est un outil de PRODUCTION (démos), pas une capacité agent. */
  private onScreencastFrame: ((buf: Uint8Array) => void) | null = null;

  /** Démarre un flux CONTINU de frames rendues (`Page.startScreencast`) — le
   * pendant vidéo de `screenshotPng` (qui ne prend qu'UN instantané). Chaque
   * frame arrive nue (juste les octets) : le rythme réel dépend du rendu de
   * la page (animations, réseau) et n'est PAS un fps fixe — `everyNthFrame`
   * ne fait qu'ÉCRÉMER ce flux organique, il ne le cadence pas. */
  async startScreencast(
    onFrame: (buf: Uint8Array) => void,
    opts: { format?: 'jpeg' | 'png'; quality?: number; everyNthFrame?: number } = {},
  ): Promise<void> {
    this.onScreencastFrame = onFrame;
    await this.send('Page.startScreencast', {
      format: opts.format ?? 'jpeg',
      quality: opts.quality ?? 90,
      everyNthFrame: Math.max(1, opts.everyNthFrame ?? 1),
    });
  }

  /** Arrête le flux — idempotent (stop sans start actif ne casse rien). */
  async stopScreencast(): Promise<void> {
    this.onScreencastFrame = null;
    await this.send('Page.stopScreencast', {}).catch(() => {});
  }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Codes des touches essentielles pour piloter un formulaire/une UI. */
const KEY_MAP: Record<string, { key: string; code: string; vk: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Esc: { key: 'Escape', code: 'Escape', vk: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  Home: { key: 'Home', code: 'Home', vk: 36 },
  End: { key: 'End', code: 'End', vk: 35 },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
  Return: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  NumpadEnter: { key: 'Enter', code: 'NumpadEnter', vk: 13, text: '\r' },
};
const KEY_MAP_LOWER: Record<string, { key: string; code: string; vk: number; text?: string }> = Object.fromEntries(
  Object.entries(KEY_MAP).map(([k, v]) => [k.toLowerCase(), v]),
);

/** Le masque CDP des modificateurs d'un combo (Alt=1, Ctrl=2, Meta=4, Shift=8).
 *
 *  « Cmd », « Command » et « Mod » (et le « CmdOrCtrl » d'Electron) disent LA
 *  TOUCHE DE COMMANDE de la machine : ⌘ sur macOS, Ctrl partout ailleurs. Les
 *  outils enseignent « Cmd+A » ; sous Windows ou Linux, l'envoyer en Meta ne
 *  faisait rien pour tout ce qui n'est pas une commande d'édition (Cmd+B,
 *  Cmd+K, Cmd+Enter…) : une page web n'y écoute que Ctrl. « Meta », « Win » et
 *  « Super » restent la touche Meta partout — qui les écrit veut cette
 *  touche-là. Un nom inconnu ne pèse rien. */
export function modificateursCdp(noms: string[], platform: string = process.platform): number {
  const commande = platform === 'darwin' ? 4 : 2;
  const masques = new Map<string, number>([
    ['alt', 1], ['option', 1],
    ['ctrl', 2], ['control', 2],
    ['meta', 4], ['super', 4], ['win', 4],
    ['cmd', commande], ['command', commande], ['mod', commande], ['cmdorctrl', commande], ['commandorcontrol', commande],
    ['shift', 8],
  ]);
  let masque = 0;
  for (const n of noms) masque |= masques.get(n.trim().toLowerCase()) ?? 0;
  return masque;
}

/** LA CIBLE A-T-ELLE GLISSÉ entre le hit-test et la pression ?
 *
 *  Entre les deux il y a plusieurs allers-retours CDP, et une page vivante
 *  bouge pendant ce laps : Google insère « Résultats pour… » APRÈS avoir
 *  rendu ses résultats, une image sans dimensions se charge, une bannière
 *  s'ouvre — et tout ce qui suit descend. On pressait alors à l'ancien point,
 *  systématiquement quelques dizaines de pixels au-dessus de la cible : le
 *  clic tombait SOUS le lien, dans le texte de description.
 *
 *  Tolérance de 2px : en dessous, c'est de l'arrondi de sous-pixel (zoom,
 *  DPR fractionnaire) et re-viser coûterait un aller-retour pour rien.
 *  Au-delà, la cible a vraiment bougé — on la suit, comme un humain corrige
 *  sa visée. */
export function pointDrifted(
  before: { x: number; y: number },
  after: { x: number; y: number },
  tol = 2,
): boolean {
  return Math.abs(after.x - before.x) > tol || Math.abs(after.y - before.y) > tol;
}
