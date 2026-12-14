import { useReferenceSettings } from '../reference-settings';

export function ReferenceSettings(props: Parameters<typeof useReferenceSettings>[0]) {
  return useReferenceSettings(props).controls;
}
