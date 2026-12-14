import 'server-only';

type OfficialContextTokenPrice = Readonly<{
  aboveTokens: number;
  input: string;
  output: string;
  cacheRead?: string;
}>;

export const officialContextTokenPrices: ReadonlyMap<string, OfficialContextTokenPrice> = new Map([
  ['claude-haiku-5-5', { aboveTokens: 100000, input: '0.5', output: '2.5' }],
  ['claude-haiku-5.5', { aboveTokens: 100000, input: '0.5', output: '2.5' }],
  ['gemini-3.1-pro-preview', { aboveTokens: 200000, input: '4.000000', output: '18.000000' }],
  ['gpt-5.6', { aboveTokens: 272000, input: '8.000000', output: '30.000000' }],
  ['gpt-6-astra', { aboveTokens: 272000, input: '20.000000', output: '75.000000' }],
  ['gpt-6-luna', { aboveTokens: 272000, input: '0.2', output: '0.75' }],
  ['gpt-6-sol', { aboveTokens: 272000, input: '4.000000', output: '15.000000' }],
  ['gpt-6.1-sol', { aboveTokens: 272000, input: '4.000000', output: '15.000000' }],
  ['gpt-6.1-terra', { aboveTokens: 272000, input: '2.000000', output: '7.5' }],
  ['gpt-6.2-sol', { aboveTokens: 272000, input: '4.000000', output: '15.000000' }],
  ['grok-4.7', { aboveTokens: 199999, input: '4', output: '12', cacheRead: '1' }],
]);
