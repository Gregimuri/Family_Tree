import type { LayoutContext } from './layout-context';
import { sortPartnersMaleLeft } from './layout-context';
import { CARD_WIDTH_CELLS, COUPLE_GAP_CELLS } from './grid-math';
import { personHalfWidthCells } from './subtree-shift';
import { sortChildrenByAge } from '../../models/person-utils';

const PITCH = CARD_WIDTH_CELLS + COUPLE_GAP_CELLS;

/**
 * Авторасположение как на эталонной схеме:
 * супруги вплотную (2 клетки), братья и сёстры подряд,
 * родители над серединой своих детей, чужие ветки не наезжают.
 */
export function layoutFamilyForest(ctx: LayoutContext): void {
  for (const seed of rootSeeds(ctx)) {
    if (ctx.isPlaced(seed)) continue;
    const members = householdOf(ctx, seed);
    const before = new Set(ctx.placements.keys());
    layoutDescendantTree(ctx, members);
    const fresh = [...ctx.placements.keys()].filter((id) => !before.has(id));
    if (anchoredToHost(ctx, fresh, before)) continue;
    const box = boxOf(ctx, fresh);
    const host = boxOf(ctx, before);
    if (box && host) shiftIds(ctx, fresh, host.right + COUPLE_GAP_CELLS - box.left);
  }
  attachAncestors(ctx);
  placeDisconnected(ctx);
  recenterParents(ctx);
  extrudeStrangers(ctx);
  separateTouchingCards(ctx);
  recenterParents(ctx);
  packWithoutOverlap(ctx);
}

/** Родители уехавшего ребёнка едут вместе с ним, если других детей в этом браке нет. */
function withExclusiveParents(ctx: LayoutContext, moving: Set<string>): string[] {
  const result = new Set(moving);
  for (const union of Object.values(ctx.project.unions)) {
    const kids = union.childIds.filter((id) => ctx.isPlaced(id));
    if (kids.length === 0 || kids.some((id) => !result.has(id))) continue;
    for (const pid of union.partnerIds) {
      if (!ctx.isPlaced(pid)) continue;
      for (const member of householdOf(ctx, pid)) result.add(member);
    }
  }
  return [...result];
}

/** Чужой блок, попавший между братьями и сёстрами, выносится за их ряд. */
function extrudeStrangers(ctx: LayoutContext): void {
  for (const union of Object.values(ctx.project.unions)) {
    const kids = union.childIds.filter((id) => ctx.isPlaced(id));
    if (kids.length < 2) continue;
    const layer = layerOf(ctx, kids[0]);
    if (kids.some((id) => layerOf(ctx, id) !== layer)) continue;
    const allowed = new Set<string>();
    for (const kid of kids) {
      for (const id of collectSubtree(ctx, householdOf(ctx, kid))) {
        if (layerOf(ctx, id) === layer) allowed.add(id);
      }
    }
    const span = boxOf(ctx, allowed);
    if (!span) continue;
    const seen = new Set<string>();
    for (const id of [...ctx.placements.keys()]) {
      if (seen.has(id) || allowed.has(id) || layerOf(ctx, id) !== layer) continue;
      const household = householdOf(ctx, id).filter((member) => layerOf(ctx, member) === layer);
      for (const member of household) seen.add(member);
      const box = boxOf(ctx, household);
      if (!box) continue;
      const center = (box.left + box.right) / 2;
      if (center <= span.left || center >= span.right) continue;
      const moving = withExclusiveParents(ctx, new Set(collectSubtree(ctx, household)));
      const movingBox = boxOf(ctx, moving);
      if (!movingBox) continue;
      const side = center < (span.left + span.right) / 2 ? 'left' : 'right';
      const delta = side === 'left'
        ? span.left - COUPLE_GAP_CELLS - movingBox.right
        : span.right + COUPLE_GAP_CELLS - movingBox.left;
      shiftIds(ctx, moving, delta);
    }
  }
}

/** Старшие в видимом графе. Порядок не зависит от центральной персоны. */
function rootSeeds(ctx: LayoutContext): string[] {
  const hasVisibleParent = (id: string): boolean => {
    const layer = layerOf(ctx, id);
    for (const uid of ctx.project.persons[id]?.parentUnionIds ?? []) {
      const partners = ctx.project.unions[uid]?.partnerIds ?? [];
      if (partners.some((pid) => ctx.personToNode.has(pid) && layerOf(ctx, pid) === layer - 1)) return true;
    }
    return false;
  };
  const roots = [...ctx.personToNode.keys()].filter((id) => !hasVisibleParent(id));
  const seeds = roots.length > 0 ? roots : [...ctx.personToNode.keys()];
  return seeds.sort((a, b) => {
    const ay = ctx.project.persons[a]?.birth?.date?.year ?? 9999;
    const by = ctx.project.persons[b]?.birth?.date?.year ?? 9999;
    if (ay !== by) return ay - by;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

function layerOf(ctx: LayoutContext, personId: string): number {
  return ctx.graphNode(personId)?.layer ?? 0;
}

function householdOf(ctx: LayoutContext, personId: string): string[] {
  const layer = layerOf(ctx, personId);
  const seen = new Set<string>();
  const queue = [personId];
  const members: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id) || !ctx.personToNode.has(id) || layerOf(ctx, id) !== layer) continue;
    seen.add(id);
    members.push(id);
    const person = ctx.project.persons[id];
    if (!person) continue;
    for (const uid of person.unionIds) {
      const partners = ctx.project.unions[uid]?.partnerIds ?? [];
      if (!partners.includes(id)) continue;
      for (const pid of partners) {
        if (!seen.has(pid)) queue.push(pid);
      }
    }
  }
  return members.length > 0 ? members : [personId];
}

function marriageKey(ctx: LayoutContext, pivotId: string, partnerId: string): number {
  for (const uid of ctx.project.persons[pivotId]?.unionIds ?? []) {
    const union = ctx.project.unions[uid];
    if (!union?.partnerIds.includes(partnerId)) continue;
    const year = union.marriageStart?.year ?? 9999;
    const month = union.marriageStart?.month ?? 0;
    const day = union.marriageStart?.day ?? 0;
    return year * 10000 + month * 100 + day;
  }
  return 99999999;
}

function orderHousehold(ctx: LayoutContext, members: string[]): string[] {
  if (members.length <= 2) return sortPartnersMaleLeft(members, ctx.project);
  const males = members.filter((id) => ctx.project.persons[id]?.gender === 'male');
  const females = members.filter((id) => ctx.project.persons[id]?.gender !== 'male');
  const byMarriage = (ids: string[], pivotId: string) =>
    [...ids].sort((a, b) => marriageKey(ctx, pivotId, a) - marriageKey(ctx, pivotId, b));

  if (males.length === 1 && females.length >= 1) {
    const wives = byMarriage(females, males[0]);
    const left = wives.length > 1 ? [wives[1]] : [];
    return [...left, males[0], wives[0], ...wives.slice(2)];
  }
  if (females.length === 1 && males.length > 1) {
    const husbands = byMarriage(males, females[0]);
    const right = husbands.length > 1 ? [husbands[1]] : [];
    return [husbands[0], females[0], ...right, ...husbands.slice(2)];
  }
  return sortPartnersMaleLeft(members, ctx.project);
}

function placeHousehold(ctx: LayoutContext, members: string[], bond: number, bondMembers?: string[]): void {
  const ordered = orderHousehold(ctx, members);
  const layer = layerOf(ctx, ordered[0]);
  const local = new Map<string, number>();
  ordered.forEach((id, index) => local.set(id, index * PITCH));
  const ref = (bondMembers ?? ordered).filter((id) => local.has(id));
  const refXs = ref.map((id) => local.get(id)!);
  const refMid = refXs.length > 0 ? (Math.min(...refXs) + Math.max(...refXs)) / 2 : 0;
  const shift = bond - refMid;
  for (const id of ordered) {
    ctx.placePerson(id, local.get(id)! + shift, { layer });
  }
}

function childrenOf(ctx: LayoutContext, parentIds: string[], parentLayer: number): string[] {
  const ids = new Set<string>();
  for (const pid of parentIds) {
    for (const uid of ctx.project.persons[pid]?.unionIds ?? []) {
      for (const cid of ctx.project.unions[uid]?.childIds ?? []) {
        if (!ctx.personToNode.has(cid) || layerOf(ctx, cid) !== parentLayer + 1) continue;
        ids.add(cid);
      }
    }
  }
  return sortChildrenByAge(ids.size ? [...ids].map((id) => ctx.project.persons[id]!).filter(Boolean) : []).map(
    (person) => person.id,
  );
}

function childHouseholds(ctx: LayoutContext, parentIds: string[]): string[][] {
  const parentLayer = layerOf(ctx, parentIds[0]);
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const cid of childrenOf(ctx, parentIds, parentLayer)) {
    if (seen.has(cid)) continue;
    const group = householdOf(ctx, cid);
    group.forEach((id) => seen.add(id));
    groups.push(group);
  }
  return groups;
}

function bloodChildId(ctx: LayoutContext, parentIds: string[], household: string[]): string {
  const parentLayer = layerOf(ctx, parentIds[0]);
  const children = new Set(childrenOf(ctx, parentIds, parentLayer));
  return household.find((id) => children.has(id)) ?? household[0];
}

function collectSubtree(ctx: LayoutContext, members: string[]): Set<string> {
  const result = new Set<string>();
  const queue = [...members];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id) || !ctx.personToNode.has(id)) continue;
    seen.add(id);
    result.add(id);
    const layer = layerOf(ctx, id);
    for (const uid of ctx.project.persons[id]?.unionIds ?? []) {
      for (const cid of ctx.project.unions[uid]?.childIds ?? []) {
        if (!ctx.personToNode.has(cid) || seen.has(cid) || layerOf(ctx, cid) <= layer) continue;
        for (const member of householdOf(ctx, cid)) {
          if (!seen.has(member)) queue.push(member);
        }
      }
    }
  }
  return result;
}

function boxOf(ctx: LayoutContext, ids: Iterable<string>): { left: number; right: number } | null {
  let left = Infinity;
  let right = -Infinity;
  for (const id of ids) {
    const placement = ctx.getPlacement(id);
    if (!placement) continue;
    const half = personHalfWidthCells(ctx, id);
    left = Math.min(left, placement.centerXCells - half);
    right = Math.max(right, placement.centerXCells + half);
  }
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null;
  return { left, right };
}

function shiftIds(ctx: LayoutContext, ids: Iterable<string>, delta: number): void {
  if (Math.abs(delta) < 0.001) return;
  for (const id of ids) {
    const placement = ctx.getPlacement(id);
    if (placement) placement.centerXCells += delta;
  }
}

function bloodSiblingIds(ctx: LayoutContext, personId: string): string[] {
  const layer = layerOf(ctx, personId);
  const ids = new Set<string>([personId]);
  for (const uid of ctx.project.persons[personId]?.parentUnionIds ?? []) {
    const union = ctx.project.unions[uid];
    if (!union) continue;
    for (const cid of union.childIds) {
      if (ctx.personToNode.has(cid) && layerOf(ctx, cid) === layer) ids.add(cid);
    }
  }
  return [...ids];
}

/** Семья человека и ряды братьев/сестёр его и супругов. Этот блок нельзя разрывать. */
function blockedCluster(ctx: LayoutContext, personId: string): Set<string> {
  const seeds = new Set<string>(householdOf(ctx, personId));
  for (const id of [...seeds]) {
    for (const sib of bloodSiblingIds(ctx, id)) seeds.add(sib);
  }
  const result = new Set<string>();
  for (const id of seeds) {
    if (!ctx.isPlaced(id)) continue;
    for (const member of collectSubtree(ctx, householdOf(ctx, id))) result.add(member);
  }
  return result;
}

function outerSide(ctx: LayoutContext, personId: string): 'left' | 'right' {
  const cluster = blockedCluster(ctx, personId);
  const box = boxOf(ctx, cluster);
  const own = boxOf(ctx, collectSubtree(ctx, householdOf(ctx, personId)));
  if (!box || !own) return 'left';
  return own.left - box.left <= box.right - own.right ? 'left' : 'right';
}

function intervalGap(a: { left: number; right: number }, b: { left: number; right: number }): number | null {
  if (a.right <= b.left) return b.left - a.right;
  if (b.right <= a.left) return a.left - b.right;
  return null;
}

/** Супруг уже стоит вплотную к своим братьям и сёстрам — этот ряд нельзя разрывать. */
function lockedInSiblingRow(ctx: LayoutContext, group: string[]): boolean {
  for (const member of group) {
    if (!ctx.isPlaced(member)) continue;
    const own = boxOf(ctx, collectSubtree(ctx, householdOf(ctx, member)));
    if (!own) continue;
    for (const sib of bloodSiblingIds(ctx, member)) {
      if (sib === member || !ctx.isPlaced(sib) || group.includes(sib)) continue;
      const sibBox = boxOf(ctx, collectSubtree(ctx, householdOf(ctx, sib)));
      if (!sibBox) continue;
      const gap = intervalGap(own, sibBox);
      if (gap !== null && gap <= COUPLE_GAP_CELLS + 1) return true;
    }
  }
  return false;
}

/** Свежая ветка уже пристыкована к стоящим родственникам — её нельзя уносить в сторону. */
function anchoredToHost(ctx: LayoutContext, fresh: string[], before: Set<string>): boolean {
  for (const id of fresh) {
    if (bloodSiblingIds(ctx, id).some((sib) => before.has(sib))) return true;
    if (householdOf(ctx, id).some((member) => before.has(member))) return true;
  }
  return false;
}

/** Брат или сестра, уже стоящие вплотную к переезжающему блоку, едут вместе с ним. */
function siblingRowMembers(ctx: LayoutContext, ids: Iterable<string>, wall: Set<string>): string[] {
  const result = new Set(ids);
  let grew = true;
  while (grew) {
    grew = false;
    const own = boxOf(ctx, result);
    if (!own) break;
    const siblings = new Set<string>();
    for (const id of result) {
      for (const sib of bloodSiblingIds(ctx, id)) {
        if (!result.has(sib) && !wall.has(sib) && ctx.isPlaced(sib)) siblings.add(sib);
      }
    }
    for (const sib of siblings) {
      const sibIds = [...collectSubtree(ctx, householdOf(ctx, sib))].filter((id) => !wall.has(id));
      const sibBox = boxOf(ctx, sibIds);
      if (!sibBox) continue;
      const gap = intervalGap(own, sibBox);
      if (gap === null || gap > COUPLE_GAP_CELLS + 1) continue;
      for (const member of sibIds) {
        if (!result.has(member)) {
          result.add(member);
          grew = true;
        }
      }
    }
  }
  return [...result];
}

/** К якорю примыкает кровный родственник, супруг остаётся с внешней стороны. */
function bloodTouchSide(ctx: LayoutContext, group: string[], anchorId: string): 'left' | 'right' | null {
  const siblings = new Set(bloodSiblingIds(ctx, anchorId));
  const blood = group.find((id) => siblings.has(id));
  if (!blood) return null;
  const ordered = orderHousehold(ctx, householdOf(ctx, blood));
  const index = ordered.indexOf(blood);
  if (index < 0) return null;
  return index >= ordered.length - 1 ? 'left' : 'right';
}

function attachBesideCluster(ctx: LayoutContext, group: string[], anchorId: string): void {
  const movingBase = [...collectSubtree(ctx, group)];
  const wall = blockedCluster(ctx, anchorId);
  for (const id of movingBase) wall.delete(id);
  const moving = siblingRowMembers(ctx, movingBase, wall);
  const movingSet = new Set(moving);
  const box = boxOf(ctx, moving);
  const cluster = boxOf(ctx, [...wall].filter((id) => !movingSet.has(id)));
  if (!box || !cluster) return;
  const gap = intervalGap(box, cluster);
  if (gap !== null && gap <= COUPLE_GAP_CELLS + 1) return;
  const side = bloodTouchSide(ctx, group, anchorId) ?? outerSide(ctx, anchorId);
  const delta = side === 'left'
    ? cluster.left - COUPLE_GAP_CELLS - box.right
    : cluster.right + COUPLE_GAP_CELLS - box.left;
  shiftIds(ctx, moving, delta);
}

function packGroupsFromOrigin(ctx: LayoutContext, groups: string[][]): void {
  let cursor = 0;
  for (const group of groups) {
    const ids = [...collectSubtree(ctx, group)];
    const box = boxOf(ctx, ids);
    if (!box) continue;
    shiftIds(ctx, ids, cursor - box.left);
    const placed = boxOf(ctx, ids);
    cursor = (placed?.right ?? cursor) + COUPLE_GAP_CELLS;
  }
}

function placeParentsOverChildren(ctx: LayoutContext, members: string[], groups: string[][]): void {
  const bloodXs = groups
    .map((group) => ctx.getPlacement(bloodChildId(ctx, members, group))?.centerXCells)
    .filter((x): x is number => x !== undefined);
  const bond = bloodXs.length > 0 ? (Math.min(...bloodXs) + Math.max(...bloodXs)) / 2 : 0;
  if (members.some((id) => ctx.isPlaced(id))) {
    const current = members
      .map((id) => ctx.getPlacement(id)?.centerXCells)
      .filter((x): x is number => x !== undefined);
    const currentMid = current.length > 0 ? (Math.min(...current) + Math.max(...current)) / 2 : bond;
    shiftIds(ctx, members.filter((id) => ctx.isPlaced(id)), bond - currentMid);
    for (const id of members) {
      if (!ctx.isPlaced(id)) ctx.placePerson(id, bond, { layer: layerOf(ctx, members[0]) });
    }
    return;
  }
  placeHousehold(ctx, members, bond);
}

function layoutDescendantTree(ctx: LayoutContext, members: string[]): void {
  if (members.length === 0 || members.every((id) => ctx.isPlaced(id))) return;

  const groups = childHouseholds(ctx, members);
  for (const group of groups) {
    if (group.some((id) => !ctx.isPlaced(id))) layoutDescendantTree(ctx, group);
  }

  if (groups.length === 0) {
    placeHousehold(ctx, members, 0);
    return;
  }

  const locked = groups.filter((group) => lockedInSiblingRow(ctx, group));
  if (locked.length === 0) {
    packGroupsFromOrigin(ctx, groups);
    const bloodXs = groups
      .map((group) => ctx.getPlacement(bloodChildId(ctx, members, group))?.centerXCells)
      .filter((x): x is number => x !== undefined);
    const mid = bloodXs.length > 0 ? (Math.min(...bloodXs) + Math.max(...bloodXs)) / 2 : 0;
    for (const group of groups) shiftIds(ctx, collectSubtree(ctx, group), -mid);
    placeHousehold(ctx, members, 0);
    return;
  }

  for (const group of groups) {
    if (locked.includes(group)) continue;
    let anchor = locked[0];
    const index = groups.indexOf(group);
    for (let step = 1; step < groups.length; step++) {
      const left = groups[index - step];
      const right = groups[index + step];
      if (left && locked.includes(left)) {
        anchor = left;
        break;
      }
      if (right && locked.includes(right)) {
        anchor = right;
        break;
      }
    }
    attachBesideCluster(ctx, group, bloodChildId(ctx, members, anchor));
  }
  placeParentsOverChildren(ctx, members, groups);
}

function arrangeAroundAnchor(ctx: LayoutContext, childIds: string[], anchorId: string): void {
  const anchorGroup = householdOf(ctx, anchorId);
  const anchorKey = new Set(anchorGroup);
  const groups: string[][] = [];
  const seen = new Set<string>();
  for (const cid of childIds) {
    if (seen.has(cid)) continue;
    const group = householdOf(ctx, cid);
    group.forEach((id) => seen.add(id));
    const isAnchor = group.some((id) => anchorKey.has(id));
    if (!isAnchor && group.some((id) => !ctx.isPlaced(id))) layoutDescendantTree(ctx, group);
    groups.push(group);
  }

  const anchorIndex = groups.findIndex((group) => group.some((id) => anchorKey.has(id)));
  if (anchorIndex < 0) return;
  const anchorPerson = groups[anchorIndex].find((id) => anchorKey.has(id)) ?? anchorId;
  for (let index = 0; index < groups.length; index++) {
    if (index === anchorIndex || lockedInSiblingRow(ctx, groups[index])) continue;
    attachBesideCluster(ctx, groups[index], anchorPerson);
  }
}

function attachAncestors(ctx: LayoutContext): void {
  const queue = [...ctx.placements.keys()];
  const seenUnions = new Set<string>();

  while (queue.length > 0) {
    const personId = queue.shift()!;
    const person = ctx.project.persons[personId];
    if (!person) continue;

    for (const unionId of person.parentUnionIds) {
      if (seenUnions.has(unionId)) continue;
      const union = ctx.project.unions[unionId];
      if (!union) continue;
      const childLayer = layerOf(ctx, personId);
      const parents = union.partnerIds.filter(
        (id) => ctx.personToNode.has(id) && layerOf(ctx, id) === childLayer - 1,
      );
      if (parents.length === 0) {
        seenUnions.add(unionId);
        continue;
      }

      for (const uid of parents.flatMap((id) => ctx.project.persons[id]?.unionIds ?? [])) {
        seenUnions.add(uid);
      }

      const childIds = childrenOf(ctx, parents, childLayer - 1);
      for (const cid of childIds) {
        if (!ctx.isPlaced(cid)) layoutDescendantTree(ctx, householdOf(ctx, cid));
      }
      if (childIds.some((id) => ctx.isPlaced(id))) {
        const anchor = childIds.includes(personId)
          ? personId
          : (childIds.find((id) => ctx.isPlaced(id)) ?? personId);
        arrangeAroundAnchor(ctx, childIds, anchor);
      }

      const placedChildren = childIds.filter((id) => ctx.isPlaced(id));
      if (placedChildren.length === 0) continue;
      const xs = placedChildren.map((id) => ctx.getPlacement(id)!.centerXCells);
      const bond = (Math.min(...xs) + Math.max(...xs)) / 2;
      const household = householdOf(ctx, parents[0]);
      if (household.some((id) => ctx.isPlaced(id))) {
        const current = household
          .map((id) => ctx.getPlacement(id)?.centerXCells)
          .filter((x): x is number => x !== undefined);
        const currentMid = current.length > 0 ? (Math.min(...current) + Math.max(...current)) / 2 : bond;
        shiftIds(ctx, household.filter((id) => ctx.isPlaced(id)), bond - currentMid);
        for (const id of household) {
          if (!ctx.isPlaced(id)) ctx.placePerson(id, bond, { layer: childLayer - 1 });
        }
      } else {
        placeHousehold(ctx, household, bond, parents);
      }

      for (const id of [...household, ...childIds]) {
        if (ctx.isPlaced(id)) queue.push(id);
      }
    }
  }
}

function placeDisconnected(ctx: LayoutContext): void {
  const pending = [...ctx.personToNode.keys()].filter((id) => !ctx.isPlaced(id));
  for (const personId of pending) {
    if (ctx.isPlaced(personId)) continue;
    const members = householdOf(ctx, personId);
    const before = new Set(ctx.placements.keys());
    layoutDescendantTree(ctx, members);
    const fresh = [...ctx.placements.keys()].filter((id) => !before.has(id));
    if (anchoredToHost(ctx, fresh, before)) continue;
    const box = boxOf(ctx, fresh);
    const host = boxOf(ctx, before);
    if (box && host) shiftIds(ctx, fresh, host.right + COUPLE_GAP_CELLS - box.left);
  }
  if ([...ctx.personToNode.keys()].some((id) => !ctx.isPlaced(id))) {
    attachAncestors(ctx);
  }
}

function recenterParents(ctx: LayoutContext): void {
  const layers = [...new Set([...ctx.placements.values()].map((p) => p.layer))].sort((a, b) => b - a);
  for (const childLayer of layers) {
    for (const union of Object.values(ctx.project.unions)) {
      const parents = union.partnerIds.filter(
        (id) => ctx.isPlaced(id) && layerOf(ctx, id) === childLayer - 1,
      );
      const children = union.childIds.filter(
        (id) => ctx.isPlaced(id) && layerOf(ctx, id) === childLayer,
      );
      if (parents.length === 0 || children.length === 0) continue;
      const childXs = children.map((id) => ctx.getPlacement(id)!.centerXCells);
      const parentXs = parents.map((id) => ctx.getPlacement(id)!.centerXCells);
      const delta =
        (Math.min(...childXs) + Math.max(...childXs)) / 2 -
        (Math.min(...parentXs) + Math.max(...parentXs)) / 2;
      if (Math.abs(delta) < 0.05) continue;
      const household = householdOf(ctx, parents[0]).filter((id) => ctx.isPlaced(id));
      shiftIds(ctx, household, delta);
    }
  }
}

function householdsOnLayer(ctx: LayoutContext, layer: number): string[][] {
  const ids = [...ctx.placements.values()].filter((p) => p.layer === layer).map((p) => p.personId);
  const seen = new Set<string>();
  const units: string[][] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const group = householdOf(ctx, id).filter((member) => ctx.getPlacement(member)?.layer === layer);
    for (const member of group) seen.add(member);
    if (group.length > 0) units.push(group);
  }
  units.sort((a, b) => {
    const ax = Math.min(...a.map((member) => ctx.getPlacement(member)!.centerXCells));
    const bx = Math.min(...b.map((member) => ctx.getPlacement(member)!.centerXCells));
    return ax - bx;
  });
  return units;
}

/** Дети, которые стоят прямо под семьёй, и супруги этих детей. */
function underColumn(ctx: LayoutContext, unit: string[], box: { left: number; right: number }): string[] {
  const moving = new Set(unit);
  const queue = [...unit];
  const seen = new Set(unit);
  while (queue.length > 0) {
    const id = queue.shift()!;
    const layer = layerOf(ctx, id);
    const person = ctx.project.persons[id];
    if (!person) continue;
    for (const uid of person.unionIds) {
      const union = ctx.project.unions[uid];
      if (!union?.partnerIds.includes(id)) continue;
      for (const cid of union.childIds) {
        if (!ctx.personToNode.has(cid) || seen.has(cid) || layerOf(ctx, cid) <= layer) continue;
        const x = ctx.getPlacement(cid)?.centerXCells;
        if (x === undefined || x < box.left - 0.5 || x > box.right + 0.5) continue;
        seen.add(cid);
        moving.add(cid);
        queue.push(cid);
        for (const spouse of householdOf(ctx, cid)) {
          if (seen.has(spouse)) continue;
          seen.add(spouse);
          moving.add(spouse);
        }
      }
    }
  }
  return [...moving];
}

function parentBox(ctx: LayoutContext, unit: string[]): { left: number; right: number } | null {
  const layer = layerOf(ctx, unit[0]);
  const parents = new Set<string>();
  for (const id of unit) {
    for (const uid of ctx.project.persons[id]?.parentUnionIds ?? []) {
      for (const pid of ctx.project.unions[uid]?.partnerIds ?? []) {
        if (!ctx.isPlaced(pid) || layerOf(ctx, pid) !== layer - 1) continue;
        for (const member of householdOf(ctx, pid)) parents.add(member);
      }
    }
  }
  return parents.size > 0 ? boxOf(ctx, parents) : null;
}

function standsUnderParents(ctx: LayoutContext, unit: string[]): boolean {
  const box = parentBox(ctx, unit);
  if (!box) return false;
  return unit.some((id) => {
    const x = ctx.getPlacement(id)?.centerXCells;
    return x !== undefined && x >= box.left - 0.5 && x <= box.right + 0.5;
  });
}

/** Стопка встаёт в ряд. Кто уже стоит под своими родителями, остаётся на месте. */
function spreadPile(ctx: LayoutContext, group: string[][]): void {
  if (group.length < 2) return;
  const boxes = group.map((unit) => boxOf(ctx, unit)!);
  const columns = group.map((unit, index) => underColumn(ctx, unit, boxes[index]));
  const members = new Set(group.flat());
  const claims = new Map<string, number>();
  for (const column of columns) {
    for (const id of column) {
      if (members.has(id)) continue;
      claims.set(id, (claims.get(id) ?? 0) + 1);
    }
  }
  const anchored = group.map((unit) => standsUnderParents(ctx, unit));
  const anchorIndex = anchored.findIndex(Boolean);
  const anchorCount = anchored.filter(Boolean).length;
  const widths = boxes.map((box) => box.right - box.left);
  const deltas = group.map(() => 0);

  if (anchorCount === 1) {
    let cursor = boxes[anchorIndex].left;
    for (let i = anchorIndex - 1; i >= 0; i--) {
      cursor -= COUPLE_GAP_CELLS + widths[i];
      deltas[i] = cursor - boxes[i].left;
    }
    cursor = boxes[anchorIndex].right + COUPLE_GAP_CELLS;
    for (let i = anchorIndex + 1; i < group.length; i++) {
      deltas[i] = cursor - boxes[i].left;
      cursor += widths[i] + COUPLE_GAP_CELLS;
    }
  } else {
    const mid = (boxes[0].left + boxes[boxes.length - 1].right) / 2;
    let width = 0;
    for (let i = 0; i < widths.length; i++) {
      width += widths[i];
      if (i > 0) width += COUPLE_GAP_CELLS;
    }
    let cursor = mid - width / 2;
    for (let i = 0; i < group.length; i++) {
      deltas[i] = cursor - boxes[i].left;
      cursor += widths[i] + COUPLE_GAP_CELLS;
    }
  }

  for (let i = 0; i < group.length; i++) {
    if (Math.abs(deltas[i]) < 0.05) continue;
    const moving = columns[i].filter((id) => members.has(id) || claims.get(id) === 1);
    shiftIds(ctx, moving, deltas[i]);
    if (anchorCount > 1 && anchored[i]) {
      const parents = parentBox(ctx, group[i]);
      if (!parents) continue;
      const layer = layerOf(ctx, group[i][0]);
      const ids = new Set<string>();
      for (const id of group[i]) {
        for (const uid of ctx.project.persons[id]?.parentUnionIds ?? []) {
          for (const pid of ctx.project.unions[uid]?.partnerIds ?? []) {
            if (ctx.isPlaced(pid) && layerOf(ctx, pid) === layer - 1) {
              for (const member of householdOf(ctx, pid)) ids.add(member);
            }
          }
        }
      }
      shiftIds(ctx, ids, deltas[i]);
    }
  }
}

/**
 * Стопка семей, севших в одну точку, разъезжается вокруг этой точки.
 * Дети, стоящие под семьёй, едут вместе с ней.
 */
function packWithoutOverlap(ctx: LayoutContext): void {
  const layers = [...new Set([...ctx.placements.values()].map((p) => p.layer))].sort((a, b) => a - b);
  for (const layer of layers) {
    const units = householdsOnLayer(ctx, layer);
    const clusters: string[][][] = [];
    let cluster: string[][] = [];
    let clusterRight = -Infinity;
    for (const unit of units) {
      const box = boxOf(ctx, unit);
      if (!box) continue;
      if (cluster.length > 0 && box.left < clusterRight + COUPLE_GAP_CELLS - 0.05) {
        cluster.push(unit);
        clusterRight = Math.max(clusterRight, box.right);
      } else {
        if (cluster.length > 0) clusters.push(cluster);
        cluster = [unit];
        clusterRight = box.right;
      }
    }
    if (cluster.length > 0) clusters.push(cluster);

    for (const group of clusters) spreadPile(ctx, group);
  }
}

function separateTouchingCards(ctx: LayoutContext): void {
  const layers = [...new Set([...ctx.placements.values()].map((p) => p.layer))];
  for (const layer of layers) {
    const ids = [...ctx.placements.values()].filter((p) => p.layer === layer).map((p) => p.personId);
    const seen = new Set<string>();
    const units: string[][] = [];
    for (const id of ids) {
      if (seen.has(id)) continue;
      const group = householdOf(ctx, id).filter((member) => ctx.getPlacement(member)?.layer === layer);
      for (const member of group) seen.add(member);
      units.push(group);
    }
    units.sort((a, b) => {
      const ax = Math.min(...a.map((member) => ctx.getPlacement(member)!.centerXCells));
      const bx = Math.min(...b.map((member) => ctx.getPlacement(member)!.centerXCells));
      return ax - bx;
    });
    let rightEdge = -Infinity;
    for (const unit of units) {
      const box = boxOf(ctx, unit);
      if (!box) continue;
      const overlap = rightEdge + COUPLE_GAP_CELLS - box.left;
      if (overlap > 0.05) shiftIds(ctx, unit, overlap);
      rightEdge = boxOf(ctx, unit)?.right ?? rightEdge;
    }
  }
}


