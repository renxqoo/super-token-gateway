import type { PublicIntegrationExamples } from '../../lib/content/contracts.generated';
import type { HomeMedium } from './home-showcase-contract';

export interface HomeApiExample {
  medium: HomeMedium;
  name: string | null;
  modelId?: string;
  examples: PublicIntegrationExamples['examples'];
  state: 'ready' | 'empty' | 'unavailable';
}
