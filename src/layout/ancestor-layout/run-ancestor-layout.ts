import type { LayoutNode, Project } from '../../types';
import type { GraphResult } from '../graph-builder';
import { LayoutContext } from './layout-context';
import { layoutFamilyForest } from './family-pack';
import { expandToLayoutNodes } from './expand-to-nodes';

/** Авторасположение: плотные семьи, родители над детьми, нижние края поколений. */
export function runAncestorLayout(project: Project, graph: GraphResult): LayoutNode[] {
  const ctx = new LayoutContext(project, graph);

  layoutFamilyForest(ctx);

  const focus = ctx.getPlacement(ctx.focusPersonId);
  if (focus && Math.abs(focus.centerXCells) > 0.01) {
    const delta = focus.centerXCells;
    for (const p of ctx.placements.values()) {
      p.centerXCells -= delta;
    }
  }

  return expandToLayoutNodes(ctx, project);
}
