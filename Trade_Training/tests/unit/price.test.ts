import { expect, it } from 'vitest';
import { priceDifference } from '../../src/components/prices';

it('renders a change at the precision of the two observations or the verified instrument setting', () => {
  expect(priceDifference(1.00006, 1)).toBe('0.00006');
  expect(priceDifference(-1.02, -1)).toBe('-0.02');
  expect(priceDifference(2e-7, 1e-7)).toBe('0.0000001');
  expect(priceDifference(1.00006, 1, 6)).toBe('0.000060');
});
