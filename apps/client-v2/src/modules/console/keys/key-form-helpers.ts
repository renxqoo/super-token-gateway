import { formatMicroCreditsPlain, formatMicroUsd, parseCreditInput } from '../../../lib/credits';
import type {
  CoreKey,
  KeyModelModality,
  KeyModelOption,
  UpdateKeyInput,
} from './core-keys-contract';
import { isKeyLabel, validCreateKey } from './core-key-validation';

export type ExpiryPreset = 'keep' | 'never' | '7d' | '30d' | '90d' | '180d' | '365d' | 'custom';

export const EXPIRY_PRESET_DAYS: Record<'7d' | '30d' | '90d' | '180d' | '365d', number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
  '180d': 180,
  '365d': 365,
};

export const BUDGET_PRESETS = [
  { credits: '100', usd: '$1' },
  { credits: '1000', usd: '$10' },
  { credits: '5000', usd: '$50' },
  { credits: '10000', usd: '$100' },
] as const;

const KNOWN_VENDORS: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  deepseek: 'DeepSeek',
  minimax: 'MiniMax',
  qwen: 'Qwen',
  xai: 'xAI',
  meta: 'Meta',
  mistral: 'Mistral',
  cohere: 'Cohere',
  bytedance: 'ByteDance',
  moonshot: 'Moonshot',
  zhipu: 'Zhipu',
};

const VENDOR_DOT_PALETTE = [
  'bg-amber-600',
  'bg-emerald-600',
  'bg-blue-600',
  'bg-indigo-600',
  'bg-orange-500',
  'bg-violet-600',
  'bg-teal-600',
  'bg-rose-600',
] as const;

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function microToBudgetInput(micro: string | null): string {
  if (micro === null) return '';
  const plain = formatMicroCreditsPlain(micro);
  return plain.replace(/\.?0+$/, '');
}

export function formatUsdPreview(budget: string, locale: string): string | null {
  const micro = parseCreditInput(budget);
  if (!micro) return null;
  const formatted = formatMicroUsd(micro, locale);
  const parts = formatted.split('.');
  if (parts.length !== 2) return formatted;
  const fraction = parts[1].replace(/0+$/, '');
  return `${parts[0]}.${fraction.padEnd(2, '0')}`;
}

export function resolveExpiryIso({
  preset,
  customLocal,
  existingIso,
  now = Date.now(),
  allowPast = false,
}: {
  preset: ExpiryPreset;
  customLocal: string;
  existingIso: string | null;
  now?: number;
  allowPast?: boolean;
}): string | null | undefined {
  if (preset === 'never') return null;
  if (preset === 'keep') return existingIso;
  if (preset === 'custom') {
    if (!customLocal) return undefined;
    const parsed = Date.parse(customLocal);
    return Number.isFinite(parsed) && (allowPast || parsed > now)
      ? new Date(parsed).toISOString()
      : undefined;
  }
  const days = EXPIRY_PRESET_DAYS[preset];
  return new Date(now + days * 86400000).toISOString();
}

export interface KeyFormErrors {
  name?: 'nameRequired' | 'nameInvalid';
  budget?: 'budgetInvalid';
  expiry?: 'expiryInvalid';
  models?: 'modelSpecificRequired' | 'limit';
}

export type KeyFormValidationResult =
  | {
      ok: true;
      data: {
        name: string;
        budgetMicro: string | null;
        models: string[];
        expiresAt: string | null;
        keepExpiry: boolean;
      };
    }
  | {
      ok: false;
      errors: KeyFormErrors;
    };

function collectDraftErrors(
  draft: {
    budgetMode: 'unlimited' | 'capped';
    budget: string;
    modelMode: 'all' | 'specific';
    models: string[];
  },
  parsed: {
    trimmedName: string;
    budgetMicro: string | null;
    expiresAt: string | null | undefined;
  },
): KeyFormErrors {
  const errors: KeyFormErrors = {};
  if (parsed.trimmedName.length === 0) errors.name = 'nameRequired';
  else if (!isKeyLabel(parsed.trimmedName, 50)) errors.name = 'nameInvalid';
  if (draft.budgetMode === 'capped' && draft.budget !== '' && !parsed.budgetMicro)
    errors.budget = 'budgetInvalid';
  if (parsed.expiresAt === undefined) errors.expiry = 'expiryInvalid';
  if (draft.modelMode === 'specific' && draft.models.length === 0)
    errors.models = 'modelSpecificRequired';
  else if (draft.modelMode === 'specific' && draft.models.length > 50) errors.models = 'limit';
  return errors;
}

export function validateKeyFormDraft(draft: {
  name: string;
  budgetMode: 'unlimited' | 'capped';
  budget: string;
  expiryPreset: ExpiryPreset;
  customExpiry: string;
  existingExpiry: string | null;
  modelMode: 'all' | 'specific';
  models: string[];
}): KeyFormValidationResult {
  const trimmedName = draft.name.trim();
  const budgetMicro =
    draft.budgetMode === 'unlimited' || draft.budget === '' ? null : parseCreditInput(draft.budget);
  const expiresAt = resolveExpiryIso({
    preset: draft.expiryPreset,
    customLocal: draft.customExpiry,
    existingIso: draft.existingExpiry,
  });
  const errors = collectDraftErrors(draft, { trimmedName, budgetMicro, expiresAt });
  if (Object.keys(errors).length > 0 || expiresAt === undefined) return { ok: false, errors };
  const resolvedModels = draft.modelMode === 'all' ? [] : draft.models;
  const candidate = {
    name: trimmedName,
    budgetMicro,
    models: resolvedModels,
    ...(draft.expiryPreset !== 'keep' && expiresAt ? { expiresAt } : {}),
  };
  if (!validCreateKey(candidate)) return { ok: false, errors: { name: 'nameInvalid' } };
  return {
    ok: true,
    data: {
      name: trimmedName,
      budgetMicro,
      models: resolvedModels,
      expiresAt,
      keepExpiry: draft.expiryPreset === 'keep',
    },
  };
}

export function deriveVendorLabel(model: KeyModelOption): string {
  if (model.vendor) return model.vendor;
  const slash = model.id.indexOf('/');
  if (slash <= 0) return 'Other';
  const raw = model.id.slice(0, slash).trim();
  const known = KNOWN_VENDORS[raw.toLowerCase()];
  if (known) return known;
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function vendorDotClass(vendor: string): string {
  let hash = 0;
  for (let index = 0; index < vendor.length; index++) {
    hash = (hash * 31 + vendor.charCodeAt(index)) >>> 0;
  }
  return VENDOR_DOT_PALETTE[hash % VENDOR_DOT_PALETTE.length];
}

export function parseBatchModelTokens(raw: string, models: KeyModelOption[]) {
  const available = new Set(models.filter((item) => item.available).map((item) => item.id));
  const tokens = [
    ...new Set(
      raw
        .split(/[\s,;]+/)
        .map((token) => token.trim())
        .filter(Boolean),
    ),
  ];
  return {
    tokens,
    matched: tokens.filter((token) => available.has(token)),
    unmatched: tokens.filter((token) => !available.has(token)),
  };
}

function sameModels(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

export function buildUpdateKeyPatch(
  original: CoreKey,
  next: {
    name: string;
    budgetMicro: string | null;
    models: string[];
    expiresAt: string | null;
    keepExpiry: boolean;
  },
): UpdateKeyInput | null {
  const patch: UpdateKeyInput = {};
  if (next.name !== original.name) patch.name = next.name;
  if (next.budgetMicro !== original.budgetMicro) patch.budgetMicro = next.budgetMicro;
  if (!sameModels(next.models, original.models)) patch.models = next.models;
  if (!next.keepExpiry && next.expiresAt !== original.expiresAt) patch.expiresAt = next.expiresAt;
  return Object.keys(patch).length > 0 ? patch : null;
}

export function initialKeyDialogDraft(editingKey?: CoreKey): {
  name: string;
  budgetMode: 'unlimited' | 'capped';
  budget: string;
  expiryPreset: ExpiryPreset;
  customExpiry: string;
  modelMode: 'all' | 'specific';
  models: string[];
} {
  return {
    name: editingKey?.name ?? '',
    budgetMode: editingKey?.budgetMicro === null ? 'unlimited' : 'capped',
    budget: editingKey ? microToBudgetInput(editingKey.budgetMicro) || '100' : '100',
    expiryPreset: editingKey?.expiresAt ? 'keep' : 'never',
    customExpiry: editingKey?.expiresAt ? editingKey.expiresAt.slice(0, 16) : '',
    modelMode: editingKey && editingKey.models.length > 0 ? 'specific' : 'all',
    models: editingKey?.models ?? [],
  };
}

function collectModalities(list: KeyModelOption[]): KeyModelModality[] {
  const modalities: KeyModelModality[] = [];
  for (const model of list) {
    if (model.modality && !modalities.includes(model.modality)) modalities.push(model.modality);
  }
  return modalities;
}

function buildGroupsAndVendors(
  allModels: KeyModelOption[],
  baseMatched: KeyModelOption[],
  chosenIds: ReadonlySet<string>,
) {
  const vendorOrder: string[] = [];
  const vendorByModel = new Map<string, string>();
  const vendorCounts = new Map<string, { visible: number; selected: number }>();
  for (const model of allModels) {
    const vendor = deriveVendorLabel(model);
    vendorByModel.set(model.id, vendor);
    if (!vendorCounts.has(vendor)) {
      vendorOrder.push(vendor);
      vendorCounts.set(vendor, { visible: 0, selected: 0 });
    }
    if (chosenIds.has(model.id)) {
      const entry = vendorCounts.get(vendor);
      if (entry) entry.selected++;
    }
  }
  for (const model of baseMatched) {
    const entry = vendorCounts.get(vendorByModel.get(model.id) ?? 'Other');
    if (entry) entry.visible++;
  }
  const vendors = vendorOrder
    .map((name) => {
      const counts = vendorCounts.get(name) ?? { visible: 0, selected: 0 };
      return { name, visibleCount: counts.visible, selectedCount: counts.selected };
    })
    .filter((entry) => entry.visibleCount > 0);
  return { vendors, vendorByModel, vendorOrder };
}

function matchesBaseFilter(
  model: KeyModelOption,
  filter: {
    onlySelected: boolean;
    chosenIds: ReadonlySet<string>;
    modalityFilter: KeyModelModality | 'all';
    needle: string;
  },
) {
  if (filter.onlySelected && !filter.chosenIds.has(model.id)) return false;
  if (filter.modalityFilter !== 'all' && model.modality !== filter.modalityFilter) return false;
  if (!filter.needle) return true;
  return `${model.id} ${model.displayName ?? ''} ${deriveVendorLabel(model)}`
    .toLowerCase()
    .includes(filter.needle);
}

interface CatalogViewInput {
  data: KeyModelOption[] | undefined;
  selected: string[];
  query: string;
  vendorFilter: string;
  modalityFilter: KeyModelModality | 'all';
  onlySelected: boolean;
}

function groupByVendor(
  vendorOrder: string[],
  visible: KeyModelOption[],
  vendorByModel: Map<string, string>,
) {
  return vendorOrder
    .map((vendor) => ({
      vendor,
      items: visible.filter((model) => vendorByModel.get(model.id) === vendor),
    }))
    .filter((group) => group.items.length > 0);
}

export function deriveCatalogView(input: CatalogViewInput) {
  const list = input.data ?? [];
  const availableIds = new Set(list.filter((model) => model.available).map((model) => model.id));
  const chosen = input.data ? input.selected.filter((id) => availableIds.has(id)) : input.selected;
  const chosenIds = new Set(chosen);
  const needle = input.query.trim().toLowerCase();
  const baseMatched = list.filter((model) =>
    matchesBaseFilter(model, {
      onlySelected: input.onlySelected,
      chosenIds,
      modalityFilter: input.modalityFilter,
      needle,
    }),
  );
  const { vendors, vendorByModel, vendorOrder } = buildGroupsAndVendors(
    list,
    baseMatched,
    chosenIds,
  );
  const activeVendor =
    input.vendorFilter === 'all' || vendors.some((vendor) => vendor.name === input.vendorFilter)
      ? input.vendorFilter
      : 'all';
  const visible = baseMatched.filter(
    (model) => activeVendor === 'all' || vendorByModel.get(model.id) === activeVendor,
  );
  const selectable = visible.filter((model) => model.available).map((model) => model.id);
  const selectedVisible = selectable.filter((id) => chosenIds.has(id)).length;
  return {
    chosen,
    chosenIds,
    modalities: collectModalities(list),
    baseMatched,
    vendors,
    vendorByModel,
    activeVendor,
    visible,
    groups: groupByVendor(vendorOrder, visible, vendorByModel),
    selectable,
    allVisibleSelected: selectable.length > 0 && selectedVisible === selectable.length,
    partiallySelected: selectedVisible > 0 && selectedVisible < selectable.length,
  };
}
