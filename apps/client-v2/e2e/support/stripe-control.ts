import type { APIRequestContext } from '@playwright/test';
import type { AuthTestCredentials } from './auth-control';

interface StripeSnapshot {
  metrics: { infoCount: number; quoteCount: number; payCount: number; listCount: number };
  wechatQuoteCount: number;
  payBodies: Record<string, unknown>[];
  orders: { id: number; trade_no: string; status: string; money: number }[];
  held: { quote: number; pay: number };
  creditedMicro: string;
}

type StripeControl =
  | { action: 'inspect' }
  | {
      action: 'configure';
      settings: {
        min?: number;
        quoteCents?: number | null;
        wechatRate?: number;
        quoteMode?: 'normal' | 'hold';
        payMode?: 'normal' | 'hold' | 'disconnect' | 'business-failure' | 'checkout-failure';
      };
    }
  | { action: 'release'; operation: 'quote' | 'pay' }
  | { action: 'status'; orderId: number; status: 'success' | 'expired' | 'failed' };

export async function controlStripe(
  request: APIRequestContext,
  credentials: AuthTestCredentials,
  command: StripeControl = { action: 'inspect' },
): Promise<StripeSnapshot> {
  const response = await request.post('/__stripe-control', {
    data: { ...credentials, ...command },
  });
  if (!response.ok()) throw new Error(`Stripe test control failed: ${response.status()}`);
  return response.json();
}
