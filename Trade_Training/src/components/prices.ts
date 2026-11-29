export function price(value: number | null | undefined, precision?: number | null) {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toLocaleString(
    'en-US',
    precision == null
      ? { maximumSignificantDigits: 12 }
      : { minimumFractionDigits: Math.min(precision, 12), maximumFractionDigits: Math.min(precision, 12) },
  );
}

function observedDecimals(value: number) {
  const [coefficient, exponent] = value.toString().split('e');
  return Math.max(0, (coefficient.split('.')[1]?.length ?? 0) - Number(exponent ?? 0));
}

/** Use the two observations' decimal places for their displayed difference. */
export function priceDifference(end: number, start: number, precision?: number | null) {
  return price(end - start, precision ?? Math.max(observedDecimals(end), observedDecimals(start)));
}
