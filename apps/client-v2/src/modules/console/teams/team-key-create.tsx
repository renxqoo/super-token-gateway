'use client';

import { useState } from 'react';
import { Dialog } from '../../../components/ui/dialog';
import { useTranslations } from '../../../lib/i18n';
import {
  CoreKeyExpiryField,
  CoreKeyModelCatalog,
  EXPIRY_PRESET_DAYS,
  KeyDialogFooter,
  KeyNameInput,
  resolveExpiryIso,
  type ExpiryPreset,
} from '../keys';
import type { TeamReceipt } from './team-contract';
import { TeamOperationPanel } from './team-operation-panel';
import { useTeamOperation, type TeamActions } from './team-operation';

function useTeamKeySummary(preset: ExpiryPreset, count: number) {
  const keys = useTranslations('console.keyPage');
  let expirySummary = keys('expiryCustom');
  if (preset === 'never') expirySummary = keys('noExpiry');
  else if (preset === '365d') expirySummary = keys('expiryOneYear');
  else if (preset === '7d' || preset === '30d' || preset === '90d' || preset === '180d') {
    expirySummary = keys('expiryDays', { days: EXPIRY_PRESET_DAYS[preset] });
  }
  const modelSummary = count === 0 ? keys('modelModeAll') : keys('summaryModelsCount', { count });
  return `${expirySummary} · ${modelSummary}`;
}

export function TeamKeyCreate({
  teamId,
  actions,
  onClose,
  onDone,
}: {
  teamId: string;
  actions: TeamActions;
  onClose: () => void;
  onDone: (receipt: TeamReceipt) => void;
}) {
  const t = useTranslations('teams');
  const keys = useTranslations('console.keyPage');
  const creation = useTranslations('keyCreation');
  const operation = useTeamOperation(actions, `key:create:${teamId}`, {
    onDone,
    onConflict: () => {},
  });
  const [name, setName] = useState('');
  const [expiryPreset, setExpiryPreset] = useState<ExpiryPreset>('never');
  const [customExpiry, setCustomExpiry] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [nameRequired, setNameRequired] = useState(false);
  const pending = operation.busy || operation.pending;
  const summary = useTeamKeySummary(expiryPreset, models.length);

  function handleSubmit() {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setNameRequired(true);
      return;
    }
    const expiry = resolveExpiryIso({
      preset: expiryPreset,
      customLocal: customExpiry,
      existingIso: null,
      allowPast: true,
    });
    let expiresAt: string | undefined;
    if (expiry === null) expiresAt = 'never';
    else if (expiry) {
      const seconds = Math.floor(Date.parse(expiry) / 1000);
      if (seconds !== 0) expiresAt = String(seconds);
    }
    operation.submit({
      kind: 'createKey',
      teamId,
      operationId: crypto.randomUUID(),
      name: trimmedName,
      models,
      ...(expiresAt !== undefined && { expiresAt }),
    });
  }

  return (
    <Dialog
      title={keys('createTitle')}
      closeLabel={keys('close')}
      className="w-[min(700px,calc(100vw-32px))]"
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          handleSubmit();
        }}
        noValidate
        aria-busy={pending}
      >
        <KeyNameInput
          value={name}
          pending={pending}
          errorMessage={nameRequired ? keys('nameRequired') : null}
          maxLength={null}
          onChange={(value) => {
            setName(value);
            setNameRequired(false);
          }}
        />
        <CoreKeyExpiryField
          preset={expiryPreset}
          customValue={customExpiry}
          existingIso={null}
          disabled={pending}
          errorMessage={null}
          allowPast
          label={t('expires')}
          onPresetChange={setExpiryPreset}
          onCustomChange={setCustomExpiry}
        />
        <fieldset className="min-w-0 space-y-2.5">
          <legend className="mb-2.5 text-[13px] font-semibold text-foreground">
            {creation('modelsLabel')}
          </legend>
          <CoreKeyModelCatalog
            selected={models}
            disabled={pending}
            showLimit={false}
            onChange={setModels}
          />
        </fieldset>
        <TeamOperationPanel operation={operation} />
        <KeyDialogFooter summary={summary} isEdit={false} pending={pending} onCancel={onClose} />
      </form>
    </Dialog>
  );
}
