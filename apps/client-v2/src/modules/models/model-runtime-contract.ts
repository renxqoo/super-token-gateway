export interface CoreModelQuote {
  id: string;
  available: boolean;
  currency: 'CREDITS';
  microPerCredit: 10000;
  inputPricePerMillion: string;
  outputPricePerMillion: string;
  inputLimit?: number;
  outputLimit?: number;
  priceVersion?: number;
}

export type PublicModelQuotes =
  | { status: 'available'; quotes: readonly CoreModelQuote[] }
  | {
      status: 'unavailable';
      reason: 'configuration' | 'unavailable' | 'invalid-response' | 'aborted';
    };

export type ModelQuoteResource = PublicModelQuotes | { status: 'pending' };
