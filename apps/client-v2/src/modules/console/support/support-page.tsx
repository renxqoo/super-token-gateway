'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { LockIcon, WrenchIcon } from 'lucide-react';
import { ButtonLink } from '../../../components/ui/button-link';
import { Card } from '../../../components/ui/card';
import { useAccountQueryScope } from '../../../lib/query';
import { useTranslations } from '../../../lib/i18n';
import { ConsolePageHeading } from '../index';
import {
  supportHref,
  type SupportActions,
  type SupportCapabilities,
  type SupportMode,
  type SupportQuery,
  type SupportReference,
} from './support-contract';
import type { SupportBootstrapInitial, SupportListInitial, SupportDetailInitial } from './query';
import {
  useSupportNavigation,
  type SupportView,
  type SupportNavigation,
} from './use-support-navigation';
import { useSupportAccess } from './use-support-access';
import { ComposerDrafts, createComposerSession } from './reply-session';
import { SupportHeader, type SupportBackLink } from './support-header';
import { SupportError } from './support-error';
import { SupportAccessRefresh } from './support-query-feedback';
import { SupportStatePanel } from './support-ui';
import { SupportList } from './support-list-page';
import { SupportNewForm } from './support-new-page';
import { SupportDetail } from './support-detail-page';

interface Entry {
  bootstrap: SupportBootstrapInitial;
  mode?: SupportMode;
  initialQuery?: SupportQuery;
  actions: SupportActions;
}

interface PageProps extends Omit<Entry, 'actions'> {
  view: SupportView;
  actions?: SupportActions;
  list?: SupportListInitial;
  detail?: SupportDetailInitial;
}

export function SupportListPage({
  initial,
  ...props
}: Omit<Entry, 'actions'> & { initial?: SupportListInitial; actions?: SupportActions }) {
  return <SupportPage {...props} view={{ screen: 'list' }} list={initial} />;
}
export function SupportNewPage({
  initialContext,
  ...props
}: Omit<Entry, 'mode'> & { initialContext?: SupportReference }) {
  return <SupportPage {...props} view={{ screen: 'new', context: initialContext }} />;
}
export function SupportDetailPage({
  id,
  initial,
  ...props
}: Entry & { id: string; initial?: SupportDetailInitial }) {
  return <SupportPage {...props} view={{ screen: 'detail', id }} detail={initial} />;
}

function SupportPage(props: PageProps) {
  const { epoch, revision, owner } = useAccountQueryScope();
  const key = JSON.stringify([
    owner?.issuer,
    owner?.id,
    revision,
    epoch,
    props.mode,
    props.view,
    props.initialQuery,
  ]);
  return <SupportContent key={key} {...props} />;
}

function SupportContent({
  bootstrap,
  mode = 'user',
  initialQuery,
  view: initialView,
  actions,
  list,
  detail,
}: PageProps) {
  const access = useSupportAccess(bootstrap, mode);
  const navigation = useSupportNavigation(
    mode,
    initialView,
    initialQuery ?? list?.query ?? { page: 1, size: 20 },
  );
  const { view, query, navigate } = navigation;
  const root = useRef<HTMLDivElement>(null);
  const page = view.screen === 'detail' ? view.id : view.screen;
  const lastView = useRef(page);
  useLayoutEffect(() => {
    if (lastView.current === page) return;
    lastView.current = page;
    const heading = root.current;
    if (!heading) return;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView?.({ block: 'start' });
  }, [page]);
  const backHref = `${supportHref(mode, undefined, query)}${view.screen === 'detail' ? `#ticket-${view.id}` : ''}`;
  const back = {
    href: backHref,
    onClick: (event: React.MouseEvent<HTMLAnchorElement>) => navigate(event, { screen: 'list' }),
  };
  const capabilities = access.data?.capabilities;
  return (
    <div ref={root} tabIndex={-1} className="w-full min-w-0 scroll-mt-24 space-y-5 outline-none">
      {access.error && <SupportError error={access.error} recover={false} />}
      {!access.available || !capabilities?.enabled ? (
        <>
          <SupportHeader mode={mode} back={view.screen === 'list' ? undefined : back} />
          <SupportUnavailable access={access} />
        </>
      ) : (
        <SupportScreens
          mode={mode}
          navigation={navigation}
          back={back}
          access={access}
          actions={actions}
          capabilities={capabilities}
          list={list}
          detail={detail}
        />
      )}
    </div>
  );
}

function SupportScreens({
  mode,
  navigation,
  back,
  access,
  capabilities,
  actions,
  list,
  detail,
}: Pick<PageProps, 'actions' | 'list' | 'detail'> & {
  mode: SupportMode;
  navigation: SupportNavigation;
  back: SupportBackLink;
  access: ReturnType<typeof useSupportAccess>;
  capabilities: Extract<SupportCapabilities, { enabled: true }>;
}) {
  const t = useTranslations('support');
  const { view, openCreated } = navigation;
  const [session] = useState(createComposerSession);
  let content;
  if (view.screen === 'new' && actions) {
    content = (
      <>
        <SupportHeader mode={mode} back={back} />
        <Card>
          <div className="px-4 pt-5 sm:px-7 sm:pt-7">
            <ConsolePageHeading title={t('newTicket')} />
          </div>
          <SupportNewForm
            onReject={access.reject}
            capabilities={capabilities}
            actions={actions}
            initialContext={view.context}
            onCreated={openCreated}
          />
        </Card>
      </>
    );
  } else if (view.screen === 'detail' && actions) {
    content = (
      <SupportDetail
        key={view.id}
        id={view.id}
        mode={mode}
        back={back}
        initial={access.acceptsInitial ? detail : undefined}
        capabilities={capabilities}
        actions={actions}
      />
    );
  } else {
    content = (
      <SupportList
        mode={mode}
        canManage={access.data?.canManage ?? false}
        initial={access.acceptsInitial ? list : undefined}
        capabilities={capabilities}
        navigation={navigation}
        interactive={Boolean(actions)}
      />
    );
  }

  return <ComposerDrafts value={session}>{content}</ComposerDrafts>;
}

function SupportUnavailable({ access }: { access: ReturnType<typeof useSupportAccess> }) {
  const t = useTranslations('support');
  const denied = access.data?.capabilities.enabled;
  const unavailable = access.data ? 'disabled' : 'errors.unavailable';
  return (
    <SupportStatePanel
      icon={
        denied ? (
          <LockIcon aria-hidden="true" className="size-5" />
        ) : (
          <WrenchIcon aria-hidden="true" className="size-5" />
        )
      }
      title={t(denied ? 'errors.forbidden' : unavailable)}
      role={denied ? 'alert' : 'status'}
      tone={denied ? 'destructive' : undefined}
      actions={
        <>
          {denied && <ButtonLink href={supportHref('user')}>{t('myTickets')}</ButtonLink>}
          <SupportAccessRefresh query={access} />
        </>
      }
    />
  );
}
