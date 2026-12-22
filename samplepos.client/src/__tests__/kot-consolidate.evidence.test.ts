import { describe, expect, it } from 'vitest';
import {
  consolidateKotLines,
  kotLineMergeKey,
  kotLineNotesMergeKey,
} from '../../../shared/utils/consolidateKotLines';
import { buildKotThermalTicket } from '../../../shared/printing/buildKotTicket';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

describe('KOT line consolidation (Samba/Toast kitchen qty)', () => {
  it('sums identical product + notes; keeps different modifiers separate', () => {
    const out = consolidateKotLines([
      { productId: 'p1', productName: 'BUSHERA WITH MILK', quantity: 1, lineNotes: 'EXTRA Salt' },
      { productId: 'p1', productName: 'BUSHERA WITH MILK', quantity: 1, lineNotes: 'EXTRA Salt' },
      { productId: 'p1', productName: 'BUSHERA WITH MILK', quantity: 1, lineNotes: 'EXTRA Salt' },
      { productId: 'p1', productName: 'BUSHERA WITH MILK', quantity: 1, lineNotes: 'EXTRA Salt' },
      { productId: 'p1', productName: 'BUSHERA WITH MILK', quantity: 1, lineNotes: 'EXTRA Salt' },
      { productId: 'p1', productName: 'BUSHERA WITH MILK', quantity: 1, lineNotes: 'Spicy' },
      { productId: 'p1', productName: 'BUSHERA WITH MILK', quantity: 1, lineNotes: 'Mild' },
      { productId: 'p1', productName: 'BUSHERA WITH MILK', quantity: 1, lineNotes: null },
      { productId: 'p1', productName: 'BUSHERA WITH MILK', quantity: 1, lineNotes: '' },
    ]);
    const byNote = Object.fromEntries(
      out.map((r) => [r.lineNotes || '(plain)', r.quantity]),
    );
    expect(byNote['EXTRA Salt']).toBe(5);
    expect(byNote.Spicy).toBe(1);
    expect(byNote.Mild).toBe(1);
    expect(byNote['(plain)']).toBe(2);
    expect(out).toHaveLength(4);
  });

  it('treats tag order as equivalent for merge key', () => {
    expect(kotLineNotesMergeKey('Mild · Spicy')).toBe(kotLineNotesMergeKey('Spicy · Mild'));
    expect(
      kotLineMergeKey({
        productId: 'p1',
        productName: 'X',
        lineNotes: 'EXTRA Salt · Spicy',
      }),
    ).toBe(
      kotLineMergeKey({
        productId: 'p1',
        productName: 'X',
        lineNotes: 'Spicy · EXTRA Salt',
      }),
    );
  });

  it('print + sendKot paths consume consolidateKotLines SSOT', () => {
    const print = readFileSync(resolve(here, '../lib/printRestaurant.ts'), 'utf8');
    const offline = readFileSync(resolve(here, '../lib/restaurantOfflineOps.ts'), 'utf8');
    const service = readFileSync(
      resolve(here, '../../../SamplePOS.Server/src/modules/restaurant/restaurantService.ts'),
      'utf8',
    );
    expect(print).toContain('buildKotThermalTicket');
    const ticket = buildKotThermalTicket({
      kotNumber: 'KOT-1',
      station: 'KITCHEN',
      tableLabel: 'T1',
      firedAt: 'now',
      items: [
        { productName: 'Burger', quantity: 1 },
        { productName: 'Burger', quantity: 2 },
        { productName: 'Fries', quantity: 1 },
      ],
    });
    expect(ticket.items.map((i) => [i.name, i.quantity])).toEqual([
      ['Burger', 3],
      ['Fries', 1],
    ]);
    expect(offline).toContain('consolidateKotLines');
    expect(service).toContain('consolidateKotLines');
    expect(service).toContain('toConsolidatedKotItems');
  });
});
