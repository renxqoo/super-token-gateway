import type { PricingEntry } from './pricing-contract';
import type { ParsedRate } from './pricing-estimator-rates';

const modalityKeys = {
  image: 'kindImage',
  video: 'kindVideo',
  text: 'kindText',
  audio: 'kindAudio',
  embedding: 'kindEmbedding',
};

const unitKeys = {
  image: 'perImage',
  second: 'perSecond',
  million_tokens: 'perTokens',
  minute: 'perMinute',
  thousand_characters: 'perChars',
  unit: 'perRequest',
};

export function formatModalityBillingUnit(
  entry: PricingEntry,
  rate: ParsedRate | null,
  translate: (key: string) => string,
): string {
  const modality = translate(modalityKeys[entry.modelKind]);
  if (!rate) return modality;
  let variant = rate.resolution;
  if (!variant && entry.modelKind === 'audio') {
    if (rate.unitKey === 'minute') variant = 'STT';
    if (rate.unitKey === 'thousand_characters') variant = 'TTS';
  }
  const unit =
    rate.unitKey === 'unit' && rate.unitName !== 'unit'
      ? rate.unitName
      : translate(unitKeys[rate.unitKey]);
  return [[modality, variant].filter(Boolean).join(' '), unit].join(' · ');
}
