import { describe, it, expect } from '@jest/globals';
import { amountToWords } from './amountToWords.js';

describe('amountToWords', () => {
    it('converts zero', () => {
        expect(amountToWords(0)).toBe('Zero Uganda Shillings Only');
    });

    it('converts single digits', () => {
        expect(amountToWords(5)).toBe('Five Uganda Shillings Only');
    });

    it('converts teens', () => {
        expect(amountToWords(17)).toBe('Seventeen Uganda Shillings Only');
    });

    it('converts tens', () => {
        expect(amountToWords(40)).toBe('Forty Uganda Shillings Only');
    });

    it('converts tens with ones', () => {
        expect(amountToWords(93)).toBe('Ninety-Three Uganda Shillings Only');
    });

    it('converts hundreds', () => {
        expect(amountToWords(500)).toBe('Five Hundred Uganda Shillings Only');
    });

    it('converts hundreds with remainder', () => {
        expect(amountToWords(215)).toBe('Two Hundred Fifteen Uganda Shillings Only');
    });

    it('converts thousands', () => {
        expect(amountToWords(1000)).toBe('One Thousand Uganda Shillings Only');
    });

    it('converts large amounts typical for UGX', () => {
        expect(amountToWords(1234567)).toBe(
            'One Million Two Hundred Thirty-Four Thousand Five Hundred Sixty-Seven Uganda Shillings Only'
        );
    });

    it('converts millions', () => {
        expect(amountToWords(5000000)).toBe('Five Million Uganda Shillings Only');
    });

    it('includes fractional units after Money rounding', () => {
        expect(amountToWords(1500.75)).toBe(
            'One Thousand Five Hundred Uganda Shillings and Seventy-Five Cents Only'
        );
    });

    it('omits zero fractional units', () => {
        expect(amountToWords(1500.00)).toBe(
            'One Thousand Five Hundred Uganda Shillings Only'
        );
    });

    it('matches Money rounding for spoken vs printed totals', () => {
        const n = 1330000;
        expect(amountToWords(n)).toBe(
            'One Million Three Hundred Thirty Thousand Uganda Shillings Only'
        );
    });

    it('handles string input', () => {
        expect(amountToWords('25000')).toBe(
            'Twenty-Five Thousand Uganda Shillings Only'
        );
    });

    it('prefixes minus for negative amounts', () => {
        expect(amountToWords(-3000)).toBe(
            'Minus Three Thousand Uganda Shillings Only'
        );
    });

    it('uses custom currency code', () => {
        expect(amountToWords(100, 'USD')).toBe('One Hundred US Dollars Only');
    });

    it('uses currency code as label for unknown codes', () => {
        expect(amountToWords(100, 'XYZ')).toBe('One Hundred XYZ Only');
    });

    it('converts billions', () => {
        expect(amountToWords(2000000000)).toBe(
            'Two Billion Uganda Shillings Only'
        );
    });
});
