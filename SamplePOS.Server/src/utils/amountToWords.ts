/**
 * Amount in words — SSOT for commercial PDFs.
 * Uses Money parse/round so spoken totals match printed currency amounts.
 */

import type Decimal from 'decimal.js';
import { CURRENCIES, Money } from './money.js';

const ones = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
    'Seventeen', 'Eighteen', 'Nineteen',
];

const tens = [
    '', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety',
];

const scales = ['', 'Thousand', 'Million', 'Billion', 'Trillion'];

const CURRENCY_LABELS: Record<string, string> = {
    UGX: 'Uganda Shillings',
    USD: 'US Dollars',
    EUR: 'Euros',
    GBP: 'British Pounds',
    KES: 'Kenya Shillings',
    TZS: 'Tanzania Shillings',
    RWF: 'Rwanda Francs',
};

const SUBUNIT_LABELS: Record<string, string> = {
    UGX: 'Cents',
    USD: 'Cents',
    EUR: 'Cents',
    GBP: 'Pence',
    KES: 'Cents',
    TZS: 'Cents',
    RWF: 'Cents',
};

function convertChunk(n: number): string {
    if (n === 0) return '';

    const parts: string[] = [];
    const hundreds = Math.floor(n / 100);
    const remainder = n % 100;

    if (hundreds > 0) {
        parts.push(`${ones[hundreds]} Hundred`);
    }

    if (remainder > 0) {
        if (remainder < 20) {
            parts.push(ones[remainder]);
        } else {
            const t = Math.floor(remainder / 10);
            const o = remainder % 10;
            parts.push(o > 0 ? `${tens[t]}-${ones[o]}` : tens[t]);
        }
    }

    return parts.join(' ');
}

function integerToWordsFromDigits(digits: string): string {
    const d = digits.replace(/^0+/, '') || '0';
    if (d === '0') return 'Zero';

    const chunks: number[] = [];
    let rest = d;
    while (rest.length > 0) {
        chunks.push(parseInt(rest.slice(-3), 10));
        rest = rest.slice(0, -3);
    }

    const parts: string[] = [];
    for (let i = chunks.length - 1; i >= 0; i--) {
        if (chunks[i] === 0) continue;
        const chunkWords = convertChunk(chunks[i]);
        const scale = scales[i] || '';
        parts.push(scale ? `${chunkWords} ${scale}` : chunkWords);
    }
    return parts.join(' ');
}

export function amountToWords(
    amount: number | string | Decimal | null | undefined,
    currencyCode?: string,
): string {
    const code = (currencyCode || Money.getCurrency().code).toUpperCase();
    const currency = CURRENCIES[code] ?? Money.getCurrency();
    const rounded = Money.round(Money.parse(amount), currency.decimalPlaces);
    const negative = Money.isNegative(rounded);
    const abs = Money.abs(rounded);
    const formatted = Money.format(abs, currency.decimalPlaces);
    const plain = formatted.split(currency.thousandsSeparator).join('');
    const [intDigits, fracDigits = ''] = plain.split(currency.decimalSeparator);
    const fracValue = parseInt(fracDigits || '0', 10);

    const label = CURRENCY_LABELS[code] || code;
    const subunit = SUBUNIT_LABELS[code] || 'Cents';
    const intWords = integerToWordsFromDigits(intDigits || '0');

    let body: string;
    if (fracValue === 0) {
        body = `${intWords} ${label} Only`;
    } else {
        body = `${intWords} ${label} and ${integerToWordsFromDigits(String(fracValue))} ${subunit} Only`;
    }

    return negative ? `Minus ${body}` : body;
}
