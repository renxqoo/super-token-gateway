export function videoSecondDisplay(rates: Readonly<Record<string, string>>) {
  const resolutions = Object.keys(rates);
  return {
    version: 2,
    currency: 'USD',
    group: 'default',
    usage_fields: [{ key: 'duration', unit: 'second', unit_quantity: '1' }],
    condition_fields: [{ key: 'resolution', values: resolutions }],
    rows: resolutions.map((resolution) => ({
      when: { resolution },
      base_price_usd: '0',
      prices: { duration: rates[resolution] },
    })),
    examples: [],
  };
}
