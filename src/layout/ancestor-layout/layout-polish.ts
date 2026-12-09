import type { LayoutContext } from './layout-context';
import { placeCoupleAtCenter } from './layout-couple';
import { COUPLE_GAP_CELLS } from './grid-math';
import {
  buildLayerUnits,
  findCoupleOnLayer,
  measureUnit,
  personHalfWidthCells,
  shiftPersons,
  shiftUnitAndBranch,
  type LayerUnit,
} from './subtree-shift';

function coupleBondCenterCells(ctx: LayoutContext, partnerIds: string[]): number {
  const xs = partnerIds
    .map((id) => ctx.getPlacement(id)?.centerXCells)
    .filter((x): x is number => x !== undefined);
  if (xs.length === 0) return 0;
  if (xs.length === 1) return xs[0];
  return (Math.min(...xs) + Math.max(...xs)) / 2;
}

/** Центр группы детей (с учётом пар на слое). */
function childGroupCenterCells(ctx: LayoutContext, childIds: string[], childLayer: number): number {
  const assigned = new Set<string>();
  let minLeft = Infinity;
  let maxRight = -Infinity;

  for (const cid of childIds) {
    for (const id of findCoupleOnLayer(ctx, cid, childLayer)) {
      if (assigned.has(id)) continue;
      assigned.add(id);
      const p = ctx.getPlacement(id)!;
      minLeft = Math.min(minLeft, p.centerXCells - personHalfWidthCells(ctx, id));
      maxRight = Math.max(maxRight, p.centerXCells + personHalfWidthCells(ctx, id));
    }
  }

  if (!Number.isFinite(minLeft)) return 0;
  return (minLeft + maxRight) / 2;
}

function collectDownFromCouple(ctx: LayoutContext, coupleIds: string[], fromLayer: number): Set<string> {
  const result = new Set<string>();
  const seen = new Set<string>();
  const queue = [...coupleIds];
  while (queue.length > 0) {
    const pid = queue.shift()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const placement = ctx.getPlacement(pid);
    if (!placement || placement.layer < fromLayer) continue;
    if (placement.layer > fromLayer) result.add(pid);
    for (const uid of ctx.project.persons[pid]?.unionIds ?? []) {
      for (const cid of ctx.project.unions[uid]?.childIds ?? []) {
        if (!ctx.isPlaced(cid) || seen.has(cid)) continue;
        const cp = ctx.getPlacement(cid)!;
        if (cp.layer <= fromLayer) continue;
        for (const id of findCoupleOnLayer(ctx, cid, cp.layer)) {
          if (!seen.has(id)) queue.push(id);
        }
      }
    }
  }
  return result;
}

interface UnionRow {
  unionId: string;
  parentLayer: number;
  childLayer: number;
}

function unionsByChildLayer(ctx: LayoutContext): UnionRow[] {
  const rows: UnionRow[] = [];
  for (const union of Object.values(ctx.project.unions)) {
    if (union.childIds.length === 0) continue;
    const parents = union.partnerIds.filter((id) => ctx.isPlaced(id));
    const children = union.childIds.filter((id) => ctx.isPlaced(id));
    if (parents.length === 0 || children.length === 0) continue;

    const parentLayer = Math.min(...parents.map((id) => ctx.getPlacement(id)!.layer));
    const childLayer = Math.max(...children.map((id) => ctx.getPlacement(id)!.layer));
    if (childLayer !== parentLayer + 1) continue;
    rows.push({ unionId: union.id, parentLayer, childLayer });
  }
  return rows.sort((a, b) => b.childLayer - a.childLayer);
}

/**
 * Снизу вверх: родители над центром группы детей (шаги 3–4).
 * Сдвигается вся ветка родителей вверх, дети не трогаются.
 */
export function alignParentsOverChildGroups(ctx: LayoutContext): void {
  for (const row of unionsByChildLayer(ctx)) {
    const union = ctx.project.unions[row.unionId]!;
    const parents = union.partnerIds.filter((id) => ctx.isPlaced(id));
    const children = union.childIds.filter((id) => ctx.isPlaced(id));
    if (parents.length === 0 || children.length === 0) continue;

    const childCenters = children.map((id) => ctx.getPlacement(id)!.centerXCells);
    const target = (Math.min(...childCenters) + Math.max(...childCenters)) / 2;
    const current =
      parents.length >= 2
        ? coupleBondCenterCells(ctx, parents)
        : ctx.getPlacement(parents[0])!.centerXCells;
    const delta = target - current;
    if (Math.abs(delta) < 0.05) continue;

    const unit: LayerUnit = {
      personIds: parents.length >= 2 ? findCoupleOnLayer(ctx, parents[0], row.parentLayer) : parents,
      ...measureUnit(
        ctx,
        parents.length >= 2 ? findCoupleOnLayer(ctx, parents[0], row.parentLayer) : parents,
      ),
    };
    shiftUnitAndBranch(ctx, unit, row.parentLayer, delta, 0);
  }
}

/** Снизу вверх: дети под серединой брака родителей (после шага 5). */
export function alignChildrenUnderParentBonds(ctx: LayoutContext): void {
  for (const row of unionsByChildLayer(ctx)) {
    const union = ctx.project.unions[row.unionId]!;
    const parents = union.partnerIds.filter((id) => ctx.isPlaced(id));
    const children = union.childIds.filter((id) => ctx.isPlaced(id));
    if (parents.length === 0 || children.length === 0) continue;

    const bondCenter = coupleBondCenterCells(ctx, parents);
    const childCenter = childGroupCenterCells(ctx, children, row.childLayer);
    const delta = bondCenter - childCenter;
    if (Math.abs(delta) < 0.05) continue;

    const toShift = new Set<string>();
    for (const cid of children) {
      const couple = findCoupleOnLayer(ctx, cid, row.childLayer);
      collectDownFromCouple(ctx, couple, row.childLayer).forEach((pid) => toShift.add(pid));
    }
    shiftPersons(ctx, toShift, delta);
  }
}

function directDescendants(ctx: LayoutContext, roots: string[]): Set<string> {
  const moving = new Set(roots);
  const result = new Set<string>();
  const queue = [...roots];
  while (queue.length > 0) {
    const pid = queue.shift()!;
    for (const uid of ctx.project.persons[pid]?.unionIds ?? []) {
      const union = ctx.project.unions[uid];
      if (!union) continue;
      const placedPartners = union.partnerIds.filter((id) => ctx.isPlaced(id));
      if (placedPartners.length === 0 || !placedPartners.every((id) => moving.has(id))) continue;
      for (const cid of union.childIds) {
        if (!ctx.isPlaced(cid) || result.has(cid)) continue;
        result.add(cid);
        moving.add(cid);
        queue.push(cid);
      }
    }
  }
  return result;
}

function ancestorsOf(ctx: LayoutContext, personIds: string[], layer: number): Set<string> {
  if (personIds.length === 0) return new Set();
  const unit: LayerUnit = { personIds, ...measureUnit(ctx, personIds) };
  return collectBranchAbove(ctx, unit, layer);
}

function collectBranchAbove(ctx: LayoutContext, unit: LayerUnit, layer: number): Set<string> {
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

/** Сдвинуть правый блок на величину наложения вместе с его предками и исключительными потомками. */
function spreadOverlappingLayer(ctx: LayoutContext, layer: number): boolean {
  let moved = false;
  for (let pass = 0; pass < 24; pass++) {
    const units = buildLayerUnitsSafe(ctx, layer);
    if (units.length < 2) break;
    let movedThisPass = false;
    for (let i = 1; i < units.length; i++) {
      const left = { ...units[i - 1], ...measureUnit(ctx, units[i - 1].personIds) };
      const right = { ...units[i], ...measureUnit(ctx, units[i].personIds) };
      const overlap = left.rightEdge + COUPLE_GAP_CELLS - right.leftEdge;
      if (overlap <= 0.01) continue;
      const move = new Set<string>(right.personIds);
      const rightAncestors = ancestorsOf(ctx, right.personIds, layer);
      const leftAncestors = ancestorsOf(ctx, left.personIds, layer);
      for (const id of rightAncestors) {
        if (!leftAncestors.has(id)) move.add(id);
      }
      for (const id of directDescendants(ctx, right.personIds)) move.add(id);
      shiftPersons(ctx, move, overlap);
      moved = true;
      movedThisPass = true;
      break;
    }
    if (!movedThisPass) break;
  }
  return moved;
}

function buildLayerUnitsSafe(ctx: LayoutContext, layer: number): LayerUnit[] {
  return buildLayerUnits(ctx, layer);
}

/** Карточки одного слоя не наезжают друг на друга, даже если блок пары растянут. */
function pushApartCards(ctx: LayoutContext, layer: number): void {
  const people = ctx.personsOnLayer(layer).sort((a, b) => a.centerXCells - b.centerXCells);
  let rightEdge = -Infinity;
  for (const person of people) {
    const half = personHalfWidthCells(ctx, person.personId);
    const overlap = rightEdge - (person.centerXCells - half);
    if (overlap > 0.05) shiftPersons(ctx, [person.personId], overlap);
    const placed = ctx.getPlacement(person.personId)!;
    rightEdge = placed.centerXCells + personHalfWidthCells(ctx, person.personId);
  }
}

/**
 * Предки стоят над своими детьми, соседние блоки не наезжают.
 * Сдвиг наложения уводит всю исключительную ветку, затем дети возвращаются под брак.
 */
export function finalizeBranchAlignment(ctx: LayoutContext): void {
  const layers = [...new Set([...ctx.placements.values()].map((p) => p.layer))].sort((a, b) => a - b);
  for (let round = 0; round < 8; round++) {
    alignParentsOverChildGroups(ctx);
    let spread = false;
    for (const layer of layers) {
      if (spreadOverlappingLayer(ctx, layer)) spread = true;
    }
    alignChildrenUnderParentBonds(ctx);
    if (!spread) break;
  }
  for (const layer of layers) pushApartCards(ctx, layer);
}

/** Центрировать пары над детьми без сдвига веток (только локальная пара). */
export function snapParentCouplesOverChildren(ctx: LayoutContext): void {
  for (const row of unionsByChildLayer(ctx)) {
    const union = ctx.project.unions[row.unionId]!;
    const parents = union.partnerIds.filter((id) => ctx.isPlaced(id));
    const children = union.childIds.filter((id) => ctx.isPlaced(id));
    if (parents.length === 0 || children.length === 0) continue;

    const target = childGroupCenterCells(ctx, children, row.childLayer);
    if (parents.length >= 2) {
      placeCoupleAtCenter(ctx, parents, target, row.parentLayer);
    } else {
      ctx.placePerson(parents[0], target, { layer: row.parentLayer });
    }
  }
}
