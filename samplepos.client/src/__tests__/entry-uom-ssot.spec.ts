import { describe, it, expect } from 'vitest';
import {
  canonicalizeEntryUomLabel,
  isVagueEntryUomLabel,
  pickEntryUomLabel,
} from '../../../shared/utils/entryUomSsot';

describe('entryUomSsot — never vague Base', () => {
  it('flags Base / Base UoM / blank as vague', () => {
    expect(isVagueEntryUomLabel('Base')).toBe(true);
    expect(isVagueEntryUomLabel('Base UoM')).toBe(true);
    expect(isVagueEntryUomLabel('base unit')).toBe(true);
    expect(isVagueEntryUomLabel('Unit')).toBe(false);
    expect(isVagueEntryUomLabel('')).toBe(true);
    expect(isVagueEntryUomLabel(null)).toBe(true);
    expect(isVagueEntryUomLabel('BOX')).toBe(false);
    expect(isVagueEntryUomLabel('PCS')).toBe(false);
    expect(isVagueEntryUomLabel('Bottle')).toBe(false);
  });

  it('canonicalizes vague labels to PCS', () => {
    expect(canonicalizeEntryUomLabel('Base')).toBe('PCS');
    expect(canonicalizeEntryUomLabel('Base UoM')).toBe('PCS');
    expect(canonicalizeEntryUomLabel(null)).toBe('PCS');
    expect(canonicalizeEntryUomLabel('CARTON')).toBe('CARTON');
  });

  it('picks first real label among candidates', () => {
    expect(pickEntryUomLabel('Base', null, 'Bottle')).toBe('Bottle');
    expect(pickEntryUomLabel('BOX', 'PCS')).toBe('BOX');
    expect(pickEntryUomLabel(null, 'Base', '')).toBe('PCS');
  });
});
