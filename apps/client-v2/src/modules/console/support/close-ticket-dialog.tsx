import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { useTranslations } from '../../../lib/i18n';
import { useConsolePageMessages } from '../index';

export function CloseTicketDialog({
  open,
  pending,
  closeTrigger,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  pending: boolean;
  closeTrigger: React.RefObject<HTMLButtonElement | null>;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const copy = useConsolePageMessages().support;
  const t = useTranslations('support');
  const consoleKeys = useTranslations('console.keyPage');
  return (
    <Dialog
      size="compact"
      headerBorder={false}
      title={t('close')}
      closeLabel={consoleKeys('close')}
      open={open}
      finalFocus={closeTrigger}
      onOpenChange={onOpenChange}
    >
      <p className="text-sm leading-6 text-on-surface-variant">{copy.confirmClose}</p>
      <div className="mt-6 flex justify-end gap-3">
        <Button
          variant="ghost"
          onClick={() => onOpenChange(false)}
          className="h-10 rounded-full px-4 text-xs font-medium text-on-surface-variant hover:bg-surface-low hover:text-foreground"
        >
          {consoleKeys('cancel')}
        </Button>
        <Button
          disabled={pending}
          onClick={onConfirm}
          className="h-10 rounded-full bg-inverse-surface px-5 text-xs font-semibold text-surface-lowest hover:opacity-90"
        >
          {t('close')}
        </Button>
      </div>
    </Dialog>
  );
}
