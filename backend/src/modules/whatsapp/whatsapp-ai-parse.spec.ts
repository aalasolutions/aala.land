import { parseAmount, parseCurrency } from './whatsapp-ai-parse';

describe('parseAmount', () => {
  it.each([
    ['8,000', 8000],
    ['8k', 8000],
    ['1.5 lakh', 150000],
    ['2 crore', 20000000],
    ['saadhe 5 crore', 55000000],
    ['dedh lakh', 150000],
    ['sawa lakh', 125000],
    ['پونے لاکھ', 75000],
    ['پونے دو لاکھ', 175000],
    ['سوا لاکھ', 125000],
    ['1 lakh 70', 170000],
    ['1 arab', 1000000000],
    ['50 hazar', 50000],
    ['٥٠ ألف', 50000],
    ['ایک لاکھ چالیس ہزار', 140000],
    ['Rs.50,000', 50000],
  ])('reads %j as %d', (text, amount) => {
    expect(parseAmount(text).amount).toBe(amount);
  });

  it('reads the currency beside the amount', () => {
    expect(parseAmount('AED 8000')).toEqual({
      amount: 8000,
      currency: 'AED',
      unknownCurrency: undefined,
    });
  });

  it('never reads an object key as a currency or a number', () => {
    expect(parseCurrency('constructor')).toBeUndefined();
    expect(parseAmount('constructor').amount).toBeUndefined();
  });
});

describe('parseAmount separators', () => {
  it('leaves a lone dot group unread, since it is 450.5 or 450,500 by locale', () => {
    expect(parseAmount('80.000').amount).toBeUndefined();
    expect(parseAmount('BHD 450.500')).toEqual({ currency: 'BHD' });
    expect(parseAmount('450.5').amount).toBe(450.5);
  });

  it('reads no dot- or space-grouped thousands', () => {
    expect(parseAmount('1.250.000,50').amount).toBeUndefined();
    expect(parseAmount('91 000 AED').amount).toBeUndefined();
  });
});
