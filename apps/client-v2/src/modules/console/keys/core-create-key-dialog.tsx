'use client';

import { useEffect, useRef, useState } from 'react';
import { Dialog } from '../../../components/ui/dialog';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { useAccountQueryScope } from '../../../lib/query';
import { useConsoleErrorRecovery } from '../account';
import { useConsolePageMessages, ConsoleResourceError, formatConsoleTemplate } from '../index';
import type { AuthError } from '../../auth';
import type { CoreKey, CreatedCoreKey, KeysActions } from './core-keys-contract';
import { CoreKeyBudgetField, type KeyBudgetIssue } from './core-key-budget-field';
import { KeyDialogFooter, KeyNameInput, ModelScopeHeader } from './core-key-dialog-fields';
import { CoreKeyExpiryField } from './core-key-expiry-field';
import { CoreKeyModelCatalog } from './core-key-model-catalog';
import {
  buildUpdateKeyPatch,
  formatUsdPreview,
  initialKeyDialogDraft,
  validateKeyFormDraft,
  type ExpiryPreset,
  type KeyFormErrors,
} from './key-form-helpers';

export interface CreatedKeySummary {
  name: string;
  budgetText: string;
  scopeExpiryText: string;
}

interface ValidatedKeyData {
  name: string;
  budgetMicro: string | null;
  models: string[];
  expiresAt: string | null;
  keepExpiry: boolean;
}

async function runKeyMutation(
  actions: KeysActions,
  editingKey: CoreKey | undefined,
  data: ValidatedKeyData,
): Promise<
  | { kind: 'noop' }
  | { kind: 'created'; key: CreatedCoreKey }
  | { kind: 'updated'; key: CoreKey }
  | { kind: 'error'; error: AuthError }
> {
  if (editingKey) {
    const patch = buildUpdateKeyPatch(editingKey, data);
    if (!patch) return { kind: 'noop' };
    const res = await actions.update(editingKey.id, patch);
    return res.ok ? { kind: 'updated', key: res.data } : { kind: 'error', error: res.error };
  }
  const res = await actions.create({
    name: data.name,
    budgetMicro: data.budgetMicro,
    models: data.models,
    ...(data.expiresAt ? { expiresAt: data.expiresAt } : {}),
  });
  return res.ok ? { kind: 'created', key: res.data } : { kind: 'error', error: res.error };
}

function useKeySubmission({
  actions,
  editingKey,
  onClose,
  onCreated,
  onUpdated,
}: {
  actions: KeysActions;
  editingKey?: CoreKey;
  onClose: () => void;
  onCreated?: (key: CreatedCoreKey, summary: CreatedKeySummary) => void;
  onUpdated?: (key: CoreKey) => void;
}) {
  const scope = useAccountQueryScope();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AuthError | null>(null);
  useConsoleErrorRecovery(error);
  const lifetime = useRef({ active: false, pending: false });

  useEffect(() => {
    const { current } = lifetime;
    current.active = true;
    return () => {
      current.active = false;
    };
  }, []);

  function close() {
    lifetime.current.active = false;
    onClose();
  }

  async function execute(data: ValidatedKeyData, summary: CreatedKeySummary) {
    if (lifetime.current.pending || !lifetime.current.active) return;
    const current = scope.capture();
    if (!current()) return;
    setError(null);
    lifetime.current.pending = true;
    setPending(true);
    try {
      const outcome = await runKeyMutation(actions, editingKey, data);
      lifetime.current.pending = false;
      if (!lifetime.current.active || !current()) return;
      setPending(false);
      if (outcome.kind === 'noop') close();
      else if (outcome.kind === 'created') onCreated?.(outcome.key, summary);
      else if (outcome.kind === 'updated') onUpdated?.(outcome.key);
      else setError(outcome.error);
    } catch {
      lifetime.current.pending = false;
      if (!lifetime.current.active || !current()) return;
      setPending(false);
      setError({ kind: 'network' });
    }
  }

  return { pending, error, close, execute };
}

function useKeyDialogForm(editingKey: CoreKey | undefined) {
  const initial = initialKeyDialogDraft(editingKey);
  const [name, setName] = useState(initial.name);
  const [budgetMode, setBudgetMode] = useState<'unlimited' | 'capped'>(initial.budgetMode);
  const [budget, setBudget] = useState(initial.budget);
  const [budgetIssue, setBudgetIssue] = useState<KeyBudgetIssue>(null);
  const [expiryPreset, setExpiryPreset] = useState<ExpiryPreset>(initial.expiryPreset);
  const [customExpiry, setCustomExpiry] = useState(initial.customExpiry);
  const [modelMode, setModelMode] = useState<'all' | 'specific'>(initial.modelMode);
  const [models, setModels] = useState<string[]>(initial.models);
  const [fieldErrors, setFieldErrors] = useState<Omit<KeyFormErrors, 'budget'>>({});

  function clearField(field: keyof Omit<KeyFormErrors, 'budget'>) {
    setFieldErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev));
  }

  function validate(): ValidatedKeyData | null {
    const validated = validateKeyFormDraft({
      name,
      budgetMode,
      budget,
      expiryPreset,
      customExpiry,
      existingExpiry: editingKey?.expiresAt ?? null,
      modelMode,
      models,
    });
    if (!validated.ok) {
      setFieldErrors({
        name: validated.errors.name,
        expiry: validated.errors.expiry,
        models: validated.errors.models,
      });
      if (validated.errors.budget && budgetIssue !== 'budgetCharacters') {
        setBudgetIssue(validated.errors.budget);
      }
      return null;
    }
    setFieldErrors({});
    if (budgetIssue === 'budgetCharacters') return null;
    return validated.data;
  }

  return {
    name,
    setName: (value: string) => {
      setName(value);
      clearField('name');
    },
    budgetMode,
    setBudgetMode: (mode: 'unlimited' | 'capped') => {
      setBudgetMode(mode);
      setBudgetIssue(null);
    },
    budget,
    setBudget,
    budgetIssue,
    setBudgetIssue,
    expiryPreset,
    setExpiryPreset: (preset: ExpiryPreset) => {
      setExpiryPreset(preset);
      clearField('expiry');
    },
    customExpiry,
    setCustomExpiry: (value: string) => {
      setCustomExpiry(value);
      clearField('expiry');
    },
    modelMode,
    setModelMode: (mode: 'all' | 'specific') => {
      setModelMode(mode);
      clearField('models');
    },
    models,
    setModels: (next: string[]) => {
      setModels(next);
      clearField('models');
    },
    fieldErrors,
    validate,
  };
}

function useKeyDialogCopy({
  fieldErrors,
  budgetMode,
  budget,
  modelMode,
  modelCount,
}: {
  fieldErrors: Omit<KeyFormErrors, 'budget'>;
  budgetMode: 'unlimited' | 'capped';
  budget: string;
  modelMode: 'all' | 'specific';
  modelCount: number;
}) {
  const t = useTranslations('console.keyPage');
  const creation = useTranslations('keyCreation');
  const locale = useLocale();
  let nameError: string | null = null;
  if (fieldErrors.name === 'nameInvalid') nameError = t('nameInvalid', { max: 50 });
  else if (fieldErrors.name) nameError = t(fieldErrors.name);
  const expiryError = fieldErrors.expiry ? t(fieldErrors.expiry) : null;
  let modelsError: string | null = null;
  if (fieldErrors.models === 'limit') modelsError = creation('limit');
  else if (fieldErrors.models) modelsError = t(fieldErrors.models);
  const usdSummary =
    budgetMode === 'unlimited' || budget === ''
      ? t('unlimitedBudget')
      : (formatUsdPreview(budget, locale) ?? t('budgetCapped'));
  const modelSummary =
    modelMode === 'all' ? t('modelModeAll') : t('summaryModelsCount', { count: modelCount });
  return { nameError, expiryError, modelsError, summary: `${usdSummary} · ${modelSummary}` };
}

export function CoreCreateKeyDialog({
  actions,
  editingKey,
  onClose,
  onCreated,
  onUpdated,
}: {
  actions: KeysActions;
  editingKey?: CoreKey;
  onClose: () => void;
  onCreated?: (key: CreatedCoreKey, summary: CreatedKeySummary) => void;
  onUpdated?: (key: CoreKey) => void;
}) {
  const isEdit = editingKey !== undefined;
  const t = useTranslations('console.keyPage');
  const resource = useTranslations('console.resource');
  const keysCopy = useConsolePageMessages().keys;
  const form = useKeyDialogForm(editingKey);
  const submission = useKeySubmission({ actions, editingKey, onClose, onCreated, onUpdated });
  const copy = useKeyDialogCopy({
    fieldErrors: form.fieldErrors,
    budgetMode: form.budgetMode,
    budget: form.budget,
    modelMode: form.modelMode,
    modelCount: form.models.length,
  });

  function buildCreatedSummary(data: ValidatedKeyData): CreatedKeySummary {
    const budgetText =
      form.budgetMode === 'unlimited' || !form.budget
        ? t('unlimitedBudget')
        : `${form.budget} ${resource('credits')}`;
    const scopeText =
      data.models.length === 0
        ? keysCopy.allModels
        : formatConsoleTemplate(keysCopy.modelsCount, { count: data.models.length });
    const expiryLabels: Record<ExpiryPreset, string> = {
      keep: keysCopy.noExpiry,
      never: keysCopy.noExpiry,
      '7d': '7d',
      '30d': '30d',
      '90d': '90d',
      '180d': '180d',
      '365d': t('expiryOneYear'),
      custom: t('expiryCustom'),
    };
    return {
      name: data.name,
      budgetText,
      scopeExpiryText: `${scopeText} · ${expiryLabels[form.expiryPreset]}`,
    };
  }

  function handleSubmit() {
    const data = form.validate();
    if (data) void submission.execute(data, buildCreatedSummary(data));
  }

  return (
    <Dialog
      title={t(isEdit ? 'editTitle' : 'createTitle')}
      description={isEdit ? keysCopy.editSubtitle : keysCopy.createSubtitle}
      headerBorder={false}
      closeLabel={t('close')}
      className="w-[min(560px,calc(100vw-32px))]"
      open
      onOpenChange={(open) => {
        if (!open) submission.close();
      }}
    >
      <form
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          handleSubmit();
        }}
        noValidate
        aria-busy={submission.pending}
      >
        <KeyNameInput
          value={form.name}
          pending={submission.pending}
          errorMessage={copy.nameError}
          onChange={form.setName}
        />
        <CoreKeyBudgetField
          mode={form.budgetMode}
          budget={form.budget}
          issue={form.budgetIssue}
          disabled={submission.pending}
          spentMicro={editingKey?.spentMicro}
          onModeChange={form.setBudgetMode}
          onChange={form.setBudget}
          onIssueChange={form.setBudgetIssue}
        />
        <CoreKeyExpiryField
          preset={form.expiryPreset}
          customValue={form.customExpiry}
          existingIso={editingKey?.expiresAt ?? null}
          disabled={submission.pending}
          errorMessage={copy.expiryError}
          onPresetChange={form.setExpiryPreset}
          onCustomChange={form.setCustomExpiry}
        />
        <div className="flex flex-col gap-2.5">
          <ModelScopeHeader
            modelMode={form.modelMode}
            selectedCount={form.models.length}
            disabled={submission.pending}
            onModeChange={form.setModelMode}
          />
          {form.modelMode === 'specific' && (
            <CoreKeyModelCatalog
              selected={form.models}
              disabled={submission.pending}
              onChange={form.setModels}
            />
          )}
          {copy.modelsError && (
            <p
              id="core-key-models-error"
              role="alert"
              className="text-xs font-medium text-rose-700"
            >
              {copy.modelsError}
            </p>
          )}
        </div>
        {submission.error && (
          <ConsoleResourceError error={submission.error} onRetry={handleSubmit} />
        )}
        <KeyDialogFooter isEdit={isEdit} pending={submission.pending} onCancel={submission.close} />
      </form>
    </Dialog>
  );
}
