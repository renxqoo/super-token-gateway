import { expect, test } from 'vitest';
import {
  compareUsageRows,
  quotaDistribution,
  shareBasisPoints,
  shortMemberLabel,
  tokenShareBasisPoints,
} from '../team-usage-buckets';

test('quotaDistribution and share helpers compute exact BigInt basis points and handle zero totals', () => {
  const dist = quotaDistribution([
    { key: 'used', micro: '125000' },
    { key: 'members', micro: '250000' },
    { key: 'pool', micro: '500000' },
  ]);
  expect(dist.total).toBe(875000n);
  expect(dist.segments.map((s) => s.basisPoints)).toEqual([1428, 2857, 5714]);

  const empty = quotaDistribution([
    { key: 'used', micro: null },
    { key: 'pool', micro: '0' },
  ]);
  expect(empty.total).toBe(0n);
  expect(empty.segments.map((s) => s.basisPoints)).toEqual([0, 0]);

  const zeroChargeTotal = {
    record_count: '4',
    charged_quota: '0',
    input_tokens: '300',
    output_tokens: '100',
  };
  const part = {
    record_count: '1',
    charged_quota: '0',
    input_tokens: '150',
    output_tokens: '50',
  };
  expect(shareBasisPoints(part, zeroChargeTotal)).toBe(0);
  expect(shareBasisPoints(part, zeroChargeTotal, 'tokens')).toBe(5000);
  expect(tokenShareBasisPoints('300', 400n)).toBe(7500);
  expect(tokenShareBasisPoints('300', 0n)).toBe(0);
  expect(compareUsageRows(part, zeroChargeTotal)).toBeGreaterThan(0);
  expect(shortMemberLabel('cccccccc-cccc-4ccc-cccc-cccccccccccc')).toBe('cccccccc…');
  expect(shortMemberLabel('short')).toBe('short');
});
