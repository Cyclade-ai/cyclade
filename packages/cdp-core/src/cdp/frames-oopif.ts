import type { CdpHost } from './types';

/** Delta (dx,dy) entre le repère LOCAL au frame du nœud et le repère RACINE de la cible. */
export async function frameDelta(
  host: CdpHost,
  backend: number,
  localX: number,
  localY: number,
  sess?: string | null,
): Promise<[number, number]> {
  try {
    const r = (await host.via(sess)('DOM.getContentQuads', { backendNodeId: backend })) as { quads?: number[][] };
    const q = r?.quads?.[0];
    if (!q || q.length < 2) return [0, 0];
    return [q[0] - localX, q[1] - localY];
  } catch {
    return [0, 0];
  }
}

/** Décalage viewport-principal du contenu d'un OOPIF (chaîne récursive jusqu'à depth 4). */
export async function oopifOffset(host: CdpHost, sess: string, depth = 0): Promise<[number, number]> {
  if (depth > 4) return [0, 0];
  const frameId = host.oopif.get(sess);
  if (!frameId) return [0, 0];
  try {
    let owner = host.oopifOwnerCache.get(sess);
    if (!owner || owner.epoch !== host.navEpoch) {
      let found: { owner: number; ownerSess: string | null } | null = null;
      const r = (await host.send('DOM.getFrameOwner', { frameId }).catch(() => null)) as { backendNodeId?: number } | null;
      if (typeof r?.backendNodeId === 'number') {
        found = { owner: r.backendNodeId, ownerSess: null };
      } else {
        for (const cand of host.oopif.keys()) {
          if (cand === sess) continue;
          const r2 = (await host.sendTo(cand, 'DOM.getFrameOwner', { frameId }).catch(() => null)) as {
            backendNodeId?: number;
          } | null;
          if (typeof r2?.backendNodeId === 'number') {
            found = { owner: r2.backendNodeId, ownerSess: cand };
            break;
          }
        }
      }
      if (!found) return [0, 0];
      owner = { epoch: host.navEpoch, owner: found.owner, ownerSess: found.ownerSess };
      host.oopifOwnerCache.set(sess, owner);
    }
    const viaOwner = owner.ownerSess ? host.sendTo.bind(host, owner.ownerSess) : host.send.bind(host);
    const r = (await viaOwner('DOM.getContentQuads', { backendNodeId: owner.owner })) as { quads?: number[][] };
    const q = r?.quads?.[0];
    if (!q || q.length < 2) return [0, 0];
    if (!owner.ownerSess) return [q[0], q[1]];
    const [px, py] = await oopifOffset(host, owner.ownerSess, depth + 1);
    return [q[0] + px, q[1] + py];
  } catch {
    return [0, 0];
  }
}

export async function resolveObject(host: CdpHost, backend: number, sess?: string | null): Promise<string> {
  const r = (await host.via(sess)('DOM.resolveNode', { backendNodeId: backend })) as {
    object?: { objectId?: string };
  };
  const id = r?.object?.objectId;
  if (!id) throw new Error(`stale node ${backend}`);
  return id;
}

export async function callOnResolvedObject(
  host: CdpHost,
  objectId: string,
  functionDeclaration: string,
  sess?: string | null,
): Promise<unknown> {
  const wrapped = `function(){ const target = (this && this.nodeType === 3 && this.parentElement) ? this.parentElement : this; return (${functionDeclaration}).call(target, this); }`;
  const r = (await host.via(sess)('Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: wrapped,
    returnByValue: true,
  })) as { result?: { value?: unknown } };
  return r?.result?.value ?? null;
}

export async function callOnNode(
  host: CdpHost,
  backend: number,
  functionDeclaration: string,
  sess?: string | null,
): Promise<unknown> {
  const objectId = await resolveObject(host, backend, sess);
  try {
    return await callOnResolvedObject(host, objectId, functionDeclaration, sess);
  } finally {
    void host.via(sess)('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}

/** Vérifie si `backend` englobe `autre` dans l'arbre composé (traversant les frontières Shadow DOM). */
export async function nodeEnglobe(
  host: CdpHost,
  backend: number,
  autre: number,
  sess?: string | null,
): Promise<boolean> {
  if (backend === autre) return true;
  let objectId: string | undefined;
  let autreId: string | undefined;
  try {
    objectId = await resolveObject(host, backend, sess);
    const r = (await host.via(sess)('DOM.resolveNode', { backendNodeId: autre })) as {
      object?: { objectId?: string };
    };
    autreId = r?.object?.objectId;
    if (!autreId) return false;
    const res = (await host.via(sess)('Runtime.callFunctionOn', {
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
    if (objectId) void host.via(sess)('Runtime.releaseObject', { objectId }).catch(() => {});
    if (autreId) void host.via(sess)('Runtime.releaseObject', { objectId: autreId }).catch(() => {});
  }
}

/** Chaîne de `backendNodeId` au sommet d'un point viewport (self -> parent -> host, jusqu'à `maxHops`). */
export async function backendChainAt(host: CdpHost, x: number, y: number, maxHops = 8): Promise<number[]> {
  const expr = `(()=>{let el=document.elementFromPoint(${Math.round(x)},${Math.round(y)}); while(el&&el.shadowRoot){const i=el.shadowRoot.elementFromPoint(${Math.round(x)},${Math.round(y)}); if(!i||i===el)break; el=i;} return el||null;})()`;
  const r = (await host.send('Runtime.evaluate', { expression: expr, returnByValue: false }).catch(() => null)) as {
    result?: { objectId?: string };
  } | null;
  let objectId = r?.result?.objectId;
  const chain: number[] = [];
  const toRelease: string[] = [];
  try {
    for (let hop = 0; objectId && hop < maxHops; hop++) {
      toRelease.push(objectId);
      try {
        const d = (await host.send('DOM.describeNode', { objectId })) as { node?: { backendNodeId?: number } };
        if (typeof d?.node?.backendNodeId === 'number') chain.push(d.node.backendNodeId);
      } catch {
        break;
      }
      if (hop + 1 >= maxHops) break;
      const pr = (await host
        .send('Runtime.callFunctionOn', {
          objectId,
          functionDeclaration:
            'function(){return this.parentElement || (this.getRootNode && this.getRootNode().host) || null;}',
          returnByValue: false,
        })
        .catch(() => null)) as { result?: { objectId?: string } } | null;
      objectId = pr?.result?.objectId;
    }
    return chain;
  } finally {
    for (const id of toRelease) {
      void host.send('Runtime.releaseObject', { objectId: id }).catch(() => {});
    }
  }
}
