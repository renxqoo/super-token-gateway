import { isDecimalInteger } from '../../lib/credits';
import type { PlaygroundRate } from './contract';

export function estimateMediaCost(
  rates: readonly PlaygroundRate[],
  selection: { resolution: string; duration?: number; audio?: boolean },
) {
  const { duration, audio, resolution } = selection;
  const unit = duration === undefined ? 'image' : 'second';
  const amounts = new Set(
    rates
      .filter(
        (rate) =>
          rate.unit === unit &&
          (rate.resolution === null || rate.resolution === resolution) &&
          (rate.durations.length === 0 ||
            (duration !== undefined && rate.durations.includes(duration))) &&
          (rate.generateAudio === null || rate.generateAudio === audio),
      )
      .map((rate) => rate.priceMicro),
  );
  const [amount] = amounts;
  return amounts.size === 1 && isDecimalInteger(amount)
    ? String(BigInt(amount) * BigInt(duration ?? 1))
    : undefined;
}
