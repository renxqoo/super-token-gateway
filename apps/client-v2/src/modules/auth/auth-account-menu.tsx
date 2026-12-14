'use client';

import { Menu } from '@base-ui/react/menu';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/ui/icon';
import { useTranslations } from '../../lib/i18n';
import { useAuth } from './session';
import { getAuthErrorMessage } from './auth-error-message';
import { toast } from '../../components/ui/toast';
import { Link } from '../../lib/navigation';

export function AuthAccountMenu({
  label,
  className,
  profileLink,
}: {
  label: string;
  className: string;
  profileLink?: { href: string; label: string };
}) {
  const t = useTranslations('auth');
  const auth = useAuth();
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState(false);
  const mounted = useRef(false);
  const submitting = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function signOut() {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    const result = await auth.logout();
    submitting.current = false;
    if (!mounted.current) return;
    setPending(false);
    if (result.ok) setOpen(false);
    else
      toast.add({
        title: getAuthErrorMessage(result.error, t(`errors.${result.error.kind}`)),
        type: 'error',
      });
  }
  if (!auth.isLogin)
    return (
      <Link
        href="/login"
        aria-label={t('login.submit')}
        title={t('login.submit')}
        className={className}
      >
        <Icon name="user" className="[&_svg]:size-4" />
      </Link>
    );
  return (
    <Menu.Root open={open} onOpenChange={setOpen}>
      <Menu.Trigger aria-label={label} title={label} className={className}>
        <Icon name="user" className="[&_svg]:size-4" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={8} align="end" className="z-100">
          <Menu.Popup
            className="grid min-w-52 max-w-[min(320px,calc(100vw-32px))] gap-1 rounded-2xl bg-popover p-2 text-popover-foreground shadow-popover"
            aria-busy={pending}
          >
            {auth.user && (
              <p className="truncate px-3 py-1.5 text-sm font-semibold text-foreground">
                {auth.user.username}
              </p>
            )}
            {profileLink && (
              <Menu.Item
                render={<Link href={profileLink.href} />}
                className="rounded-xl px-3 py-2 text-start text-sm text-foreground outline-none data-highlighted:bg-surface-low"
              >
                {profileLink.label}
              </Menu.Item>
            )}
            <Menu.Item
              disabled={pending}
              closeOnClick={false}
              onClick={() => void signOut()}
              className="rounded-xl px-3 py-2 text-start text-sm text-foreground outline-none data-highlighted:bg-surface-low data-disabled:opacity-50"
            >
              {t(pending ? 'signingOut' : 'signOut')}
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
