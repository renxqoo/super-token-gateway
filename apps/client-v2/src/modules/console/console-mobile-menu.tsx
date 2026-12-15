import { useRef, type ReactNode } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Wordmark } from '../../components/layout/wordmark';
import { Icon } from '../../components/ui/icon';
import { useTranslations } from '../../lib/i18n';
import { ConsoleSidebarFooter } from './console-sidebar-footer';
import { ConsoleMenu } from './console-menu';

export function ConsoleMobileMenu({
  onNavigate,
  header,
  nav,
}: {
  onNavigate: () => void;
  header?: ReactNode;
  nav?: ReactNode;
}) {
  const t = useTranslations('console');
  const closeRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog.Portal>
      <Dialog.Backdrop className="fixed inset-0 z-80 bg-[#0B0D11]/50 dark:bg-black/60 backdrop-blur-sm" />
      <Dialog.Popup
        initialFocus={closeRef}
        className="ambient-sidebar fixed inset-y-0 start-0 z-90 flex w-[min(288px,85vw)] flex-col overflow-y-auto bg-sidebar px-1 pt-6 pb-5 text-sidebar-foreground"
        aria-describedby={undefined}
      >
        <div className="mb-5 flex items-center justify-between px-4">
          <Wordmark />
          <Dialog.Close
            ref={closeRef}
            aria-label={t('closeMenu')}
            className="grid size-9 place-items-center rounded-full hover:bg-surface-subtle"
          >
            <Icon name="x" />
          </Dialog.Close>
        </div>
        <Dialog.Title className="sr-only">{t('mobileNavigation')}</Dialog.Title>
        {header && <div className="mb-3 px-3">{header}</div>}
        {nav ?? <ConsoleMenu mobile onNavigate={onNavigate} />}
        <div className="px-3">
          <ConsoleSidebarFooter onNavigate={onNavigate} />
        </div>
      </Dialog.Popup>
    </Dialog.Portal>
  );
}
