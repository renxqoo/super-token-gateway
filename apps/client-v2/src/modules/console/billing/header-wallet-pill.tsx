'use client';

import { Link, usePathname } from '../../../lib/navigation';
import { useTranslations } from '../../../lib/i18n';
import { CreditAmount } from '../index';
import { getConsoleHref, parseConsoleWorkspace } from '../routes';
import { useWalletQuery } from './query';

export function HeaderWalletPill() {
  const workspace = parseConsoleWorkspace(usePathname());
  if (
    workspace.kind === 'team' ||
    workspace.section === 'dashboard' ||
    workspace.section === 'billing'
  )
    return null;
  return <PersonalBalance />;
}

function PersonalBalance() {
  const t = useTranslations('console');
  const { data: wallet } = useWalletQuery();
  const billingHref = getConsoleHref('billing');

  return (
    <Link
      href={billingHref}
      className="hidden h-9 max-w-56 items-center gap-2 rounded-lg border border-border px-3 text-xs font-medium text-foreground hover:bg-surface-low lg:inline-flex"
    >
      <span className="truncate">
        {wallet ? <CreditAmount micro={wallet.balanceMicro} /> : t('billing')}
      </span>
      <span aria-hidden="true" className="text-base text-brand-secondary">
        +
      </span>
    </Link>
  );
}
