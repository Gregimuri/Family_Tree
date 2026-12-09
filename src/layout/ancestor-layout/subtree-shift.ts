import type { LayoutContext } from './layout-context';
import { getCardScale } from '../graph-builder';
import { CARD_WIDTH_CELLS, COUPLE_GAP_CELLS, cardHalfWidthCells } from './grid-math';

export function personHalfWidthCells(ctx: LayoutContext, personId: string): number {
  const p = ctx.getPlacement(personId);
  const gn = ctx.graphNode(personId);
  if (!p || !gn) return CARD_WIDTH_CELLS / 2;
  const scale = getCardScale(
    p.layer,
    p.isSideBranch,
    gn.branchDepth,
    ctx.project.viewSettings.cardSizeMode,
  );
  return cardHalfWidthCells(scale);
}

export function shiftPersons(ctx: LayoutContext, personIds: Iterable<string>, delta: number): void {
  if (Math.abs(delta) < 0.001) return;
  for (const pid of personIds) {
    const p = ctx.getPlacement(pid);
    if (p) p.centerXCells += delta;
  }
}

function sameLayerPartners(ctx: LayoutContext, personId: string, layer: number): string[] {
  const person = ctx.project.persons[personId];
  if (!person) return [];
  const ids: string[] = [];
  for (const uid of [...person.unionIds, ...person.parentUnionIds]) {
    const partners = ctx.project.unions[uid]?.partnerIds ?? [];
    if (!partners.includes(personId)) continue;
    for (const pid of partners) {
      if (ctx.getPlacement(pid)?.layer === layer && ctx.personToNode.has(pid)) ids.push(pid);
    }
  }
  return ids;
}

/** Все соседи по браку на одном слое. Человек входит только в одну такую группу. */
export function findCoupleOnLayer(ctx: LayoutContext, personId: string, layer: number): string[] {
  const placement = ctx.getPlacement(personId);
  if (!placement || placement.layer !== layer || !ctx.personToNode.has(personId)) return [personId];

  const component: string[] = [];
  const seen = new Set<string>();
  const queue = [personId];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    const onLayer = ctx.getPlacement(id)?.layer === layer && ctx.personToNode.has(id);
    if (!onLayer) continue;
    seen.add(id);
    component.push(id);
    for (const pid of sameLayerPartners(ctx, id, layer)) {
      if (!seen.has(pid)) queue.push(pid);
    }
  }
  return component.length > 0 ? component : [personId];
}

function childrenBelowUnit(ctx: LayoutContext, partnerIds: string[], parentLayer: number): string[] {
  const childLayer = parentLayer + 1;
  const partnerSet = new Set(partnerIds);
  const result: string[] = [];
  for (const union of Object.values(ctx.project.unions)) {
    if (!union.childIds.some((cid) => ctx.isPlaced(cid))) continue;
    if (!union.partnerIds.some((id) => partnerSet.has(id))) continue;
    for (const cid of union.childIds) {
      const p = ctx.getPlacement(cid);
      if (p && p.layer === childLayer) result.push(cid);
    }
  }
  return [...new Set(result)];
}

export interface LayerUnit {
  personIds: string[];
  leftEdge: number;
  rightEdge: number;
  centerX: number;
}

export function measureUnit(
  ctx: LayoutContext,
  personIds: string[],
): Pick<LayerUnit, 'leftEdge' | 'rightEdge' | 'centerX'> {
  const leftEdge = Math.min(
    ...personIds.map((id) => ctx.getPlacement(id)!.centerXCells - personHalfWidthCells(ctx, id)),
  );
  const rightEdge = Math.max(
    ...personIds.map((id) => ctx.getPlacement(id)!.centerXCells + personHalfWidthCells(ctx, id)),
  );
  return { leftEdge, rightEdge, centerX: (leftEdge + rightEdge) / 2 };
}

export function buildLayerUnits(ctx: LayoutContext, layer: number): LayerUnit[] {
  const onLayer = ctx.personsOnLayer(layer).sort((a, b) => a.centerXCells - b.centerXCells);
  const assigned = new Set<string>();
  const units: LayerUnit[] = [];

  for (const placement of onLayer) {
    if (assigned.has(placement.personId)) continue;
    const coupleIds = findCoupleOnLayer(ctx, placement.personId, layer).filter(
      (id) => !assigned.has(id) && ctx.getPlacement(id)?.layer === layer,
    );
    if (coupleIds.length === 0) continue;
    coupleIds.forEach((id) => assigned.add(id));
    units.push({ personIds: coupleIds, ...measureUnit(ctx, coupleIds) });
  }

  return units.sort((a, b) => a.leftEdge - b.leftEdge);
}

function shiftAmountsForLayer(ctx: LayoutContext, layer: number): { pairShift: number; descendantShift: number } {
  const units = buildLayerUnits(ctx, layer);
  const count = units.reduce((sum, u) => sum + u.personIds.length, 0);
  return {
    pairShift: count >= 4 ? CARD_WIDTH_CELLS : CARD_WIDTH_CELLS / 2,
    descendantShift: count >= 4 ? CARD_WIDTH_CELLS / 2 : CARD_WIDTH_CELLS / 4,
  };
}

function collectBranchAboveUnit(ctx: LayoutContext, unit: LayerUnit, layer: number): Set<string> {
  const result = new Set<string>();
  const queue = [...unit.personIds];
  const seen = new Set(unit.personIds);

  while (queue.length > 0) {
    const pid = queue.shift()!;
    for (const puid of ctx.project.persons[pid]?.parentUnionIds ?? []) {
      for (const parentId of ctx.project.unions[puid]?.partnerIds ?? []) {
        if (!ctx.isPlaced(parentId) || seen.has(parentId)) continue;
        const pp = ctx.getPlacement(parentId)!;
        if (pp.layer >= layer) continue;
        const couple = findCoupleOnLayer(ctx, parentId, pp.layer);
        for (const id of couple) {
          if (seen.has(id)) continue;
          seen.add(id);
          result.add(id);
          queue.push(id);
        }
      }
    }
  }
  return result;
}

function collectBranchBelowUnit(ctx: LayoutContext, unit: LayerUnit, layer: number): Set<string> {
  const result = new Set<string>();
  const seen = new Set<string>();
  const queue: string[] = [];

  for (const cid of childrenBelowUnit(ctx, unit.personIds, layer)) {
    const childLayer = layer + 1;
    for (const id of findCoupleOnLayer(ctx, cid, childLayer)) {
      if (!seen.has(id)) {
        seen.add(id);
        result.add(id);
        queue.push(id);
      }
    }
  }

  while (queue.length > 0) {
    const pid = queue.shift()!;
    const placement = ctx.getPlacement(pid);
    if (!placement || placement.layer <= layer) continue;

    for (const uid of ctx.project.persons[pid]?.unionIds ?? []) {
      for (const cid of ctx.project.unions[uid]?.childIds ?? []) {
        if (!ctx.isPlaced(cid)) continue;
        const cp = ctx.getPlacement(cid)!;
        if (cp.layer <= layer) continue;
        for (const id of findCoupleOnLayer(ctx, cid, cp.layer)) {
          if (!seen.has(id)) {
            seen.add(id);
            result.add(id);
            queue.push(id);
          }
        }
      }
    }
  }

  unit.personIds.forEach((id) => result.delete(id));
  return result;
}

export function shiftUnitAndBranch(
  ctx: LayoutContext,
  unit: LayerUnit,
  layer: number,
  unitDelta: number,
  descendantDelta: number,
): void {
  if (Math.abs(unitDelta) < 0.001 && Math.abs(descendantDelta) < 0.001) return;

  shiftPersons(ctx, unit.personIds, unitDelta);

  const ancestors = collectBranchAboveUnit(ctx, unit, layer);
  shiftPersons(ctx, ancestors, unitDelta);

  const descendants = collectBranchBelowUnit(ctx, unit, layer);
  shiftPersons(ctx, descendants, descendantDelta);
}

/**
 * Шаг 5 (документ): сдвинуть правую пару вправо; потомок с семьёй — на фиксированную
 * половину/четверть карточки (зависит от числа персон на слое), не симметрично.
 */
function resolveOverlapBetweenUnits(
  ctx: LayoutContext,
  _left: LayerUnit,
  right: LayerUnit,
  layer: number,
  totalShift: number,
  descendantShift: number,
): void {
  shiftUnitAndBranch(ctx, right, layer, totalShift, descendantShift);
}

/** Шаг 5: устранение наложений на слое. */
export function resolveLayerCollisionStep5(ctx: LayoutContext, layer: number): boolean {
  const { pairShift, descendantShift } = shiftAmountsForLayer(ctx, layer);
  let collided = false;

  for (let pass = 0; pass < 32; pass++) {
    const units = buildLayerUnits(ctx, layer);
    if (units.length < 2) break;

    let movedThisPass = false;
    for (let i = 1; i < units.length; i++) {
      Object.assign(units[i - 1], measureUnit(ctx, units[i - 1].personIds));
      Object.assign(units[i], measureUnit(ctx, units[i].personIds));
      const overlap = units[i - 1].rightEdge + COUPLE_GAP_CELLS - units[i].leftEdge;
      if (overlap <= 0.01) continue;

      movedThisPass = true;
      collided = true;
      const totalShift = Math.max(overlap, pairShift);
      resolveOverlapBetweenUnits(ctx, units[i - 1], units[i], layer, totalShift, descendantShift);
    }
    if (!movedThisPass) break;
  }

  return collided;
}

/** Итеративно устраняет наложения на всех слоях (шаг 5). */
export function resolveAllLayerCollisions(ctx: LayoutContext, maxRounds = 64): void {
  const layers = [...new Set([...ctx.placements.values()].map((p) => p.layer))].sort(
    (a, b) => a - b,
  );

  for (let round = 0; round < maxRounds; round++) {
    let any = false;
    for (const layer of layers) {
      if (resolveLayerCollisionStep5(ctx, layer)) any = true;
    }
    if (!any) break;
  }
}

export function centerLineageAncestorsOverFocus(ctx: LayoutContext): void {
  const focus = ctx.getPlacement(ctx.focusPersonId);
  if (!focus) return;

  const lineage = new Set<string>();
  const queue = [ctx.focusPersonId];
  const seen = new Set([ctx.focusPersonId]);
  while (queue.length > 0) {
    const pid = queue.shift()!;
    for (const puid of ctx.project.persons[pid]?.parentUnionIds ?? []) {
      for (const parentId of ctx.project.unions[puid]?.partnerIds ?? []) {
        if (seen.has(parentId) || !ctx.personToNode.has(parentId)) continue;
        seen.add(parentId);
        lineage.add(parentId);
        queue.push(parentId);
      }
    }
  }

  const ancestors = [...ctx.placements.values()].filter(
    (p) => p.layer < 0 && lineage.has(p.personId),
  );
  if (ancestors.length === 0) return;

  const min = Math.min(
    ...ancestors.map((p) => p.centerXCells - personHalfWidthCells(ctx, p.personId)),
  );
  const max = Math.max(
    ...ancestors.map((p) => p.centerXCells + personHalfWidthCells(ctx, p.personId)),
  );
  const delta = focus.centerXCells - (min + max) / 2;
  if (Math.abs(delta) < 0.01) return;

  for (const p of ctx.placements.values()) {
    p.centerXCells += delta;
  }
}

/** @deprecated Использовать resolveAllLayerCollisions (шаг 5). */
export function resolveMicroOverlaps(ctx: LayoutContext, maxRounds = 32): void {
  resolveAllLayerCollisions(ctx, maxRounds);
}

/** @deprecated */
export function collectDescendantBranch(
  ctx: LayoutContext,
  rootPersonId: string,
  fromLayer: number,
): Set<string> {
  const unit: LayerUnit = {
    personIds: [rootPersonId],
    ...measureUnit(ctx, [rootPersonId]),
  };
  return collectBranchBelowUnit(ctx, unit, fromLayer);
}

/** @deprecated */
export function collectAncestorBranch(
  ctx: LayoutContext,
  rootPersonId: string,
  fromLayer: number,
): Set<string> {
  const unit: LayerUnit = {
    personIds: [rootPersonId],
    ...measureUnit(ctx, [rootPersonId]),
  };
  return collectBranchAboveUnit(ctx, unit, fromLayer);
}

/** @deprecated */
export function collectDescendantSubtree(ctx: LayoutContext, rootPersonId: string): Set<string> {
  const placement = ctx.getPlacement(rootPersonId);
  const fromLayer = placement ? placement.layer - 1 : -999;
  return collectDescendantBranch(ctx, rootPersonId, fromLayer);
}

/** @deprecated */
export function collectTowardCenterSubtree(ctx: LayoutContext, rootPersonId: string): Set<string> {
  return collectDescendantBranch(ctx, rootPersonId, -999);
}
