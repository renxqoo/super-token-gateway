export const studioTestModels = ['MiniMax-M3.1-Flash', 'demo/orion.text-v1'];

export function studioTestPricing(id: string) {
  return {
    id,
    available: true,
    currency: 'CREDITS',
    micro_per_credit: 10000,
    price_unit: 'units_per_million_tokens',
    input_price_per_million: '1000000',
    output_price_per_million: '2000000',
    input_limit: 4096,
    output_limit: 2048,
    price_version: 3,
  };
}
