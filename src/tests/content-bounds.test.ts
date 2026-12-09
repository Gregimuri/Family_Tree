import { describe, it, expect } from 'vitest';
import { createEmptyProject } from '../models/defaults';
import { buildLayout } from '../layout';
import { getTreeSheetBounds } from '../layout/content-bounds';
import { CARD_H_TEXT, CARD_W } from '../layout/card-dimensions';
import {
  MARRIAGE_BOND_LABEL_HEIGHT,
  coupleBondMidpoint,
  marriageLabelTopY,
} from '../layout/edge-router';

describe('tree sheet bounds', () => {
  it('includes edge geometry beyond card boxes', () => {
    const project = createEmptyProject();
    const layout = buildLayout(project);
    const nodeBounds = layout.bounds;
    const sheet = getTreeSheetBounds(layout);

    expect(sheet.minX).toBeLessThanOrEqual(nodeBounds.minX);
    expect(sheet.minY).toBeLessThanOrEqual(nodeBounds.minY);
    expect(sheet.maxX).toBeGreaterThanOrEqual(nodeBounds.maxX);
    expect(sheet.maxY).toBeGreaterThanOrEqual(nodeBounds.maxY);
    expect(sheet.maxX - sheet.minX).toBeGreaterThanOrEqual(CARD_W);
    expect(sheet.maxY - sheet.minY).toBeGreaterThanOrEqual(CARD_H_TEXT);
  });

  it('matches actual node and edge geometry without artificial inflation', () => {
    const project = createEmptyProject();
    const layout = buildLayout(project);
    const nodeBounds = layout.bounds;
    const sheet = getTreeSheetBounds(layout);

    expect(sheet.maxY - sheet.minY).toBeLessThanOrEqual(nodeBounds.maxY - nodeBounds.minY + 40);
    expect(sheet.maxY).toBeGreaterThanOrEqual(nodeBounds.maxY - 1);
  });

  it('keeps the marriage label inside the sheet when spouses have different card heights', () => {
    const project = createEmptyProject();
    const people = Object.values(project.persons);
    const mother = people.find((p) => p.gender === 'female') ?? people[1];
    mother.avatar = { mediaId: 'photo', x: 0, y: 0, width: 1, height: 1, rotation: 0, scale: 1 };
    project.media = {
      photo: { id: 'photo', type: 'photo', filename: 'a.jpg', description: '', personIds: [mother.id] },
    };
    const union = Object.values(project.unions)[0];
    union.marriageStart = { year: 1890, month: 7, day: 1 };
    union.marriageEnd = { year: 1960, month: 12, day: 12 };
    project.viewSettings.cardFields.showPhoto = true;
    project.viewSettings.cardFields.marriageDateFormat = 'full';

    const layout = buildLayout(project);
    const sheet = getTreeSheetBounds(layout, project);
    const bond = layout.edges.find((e) => e.id.startsWith('bond@'));
    expect(bond).toBeTruthy();
    const mid = coupleBondMidpoint(bond!.points);
    expect(mid).toBeTruthy();
    const labelBottom = marriageLabelTopY(mid!.y) + MARRIAGE_BOND_LABEL_HEIGHT;
    expect(sheet.maxY).toBeGreaterThanOrEqual(labelBottom);
  });
});
