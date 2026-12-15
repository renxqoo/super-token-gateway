'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useAuth, getAuthReturnTo } from '../auth';
import { useLocale, useTranslations } from '../../lib/i18n';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { localizedPath } from '../../lib/localized-path';
import type { PlaygroundIdentity, PlaygroundModel } from './contract';
import type { CreationSource } from './creation-source';
import { useAccountQueryScope, sameQueryOwner } from '../../lib/query';
import { invalidateWallet } from '../console/billing/cache';
import type { ReferenceSlot } from './reference-field';
import { scheduleDeadline } from '../../lib/schedule-deadline';

export type CreationConfiguration =
  | {
      kind: 'image';
      resolution: string;
      aspect: string | null;
      editing: boolean;
      slots: ReferenceSlot[];
    }
  | {
      kind: 'video';
      resolution: string;
      aspect: string;
      duration: number | null | undefined;
      fixed: boolean | undefined;
      audio: boolean | undefined;
      animate: boolean;
      first: ReferenceSlot[];
      last: ReferenceSlot[];
      motion?: ReferenceSlot;
    };
export interface CreationDraft {
  model: Pick<PlaygroundModel, 'id' | 'slug' | 'locale'>;
  prompt: string;
  configuration: CreationConfiguration;
  source?: CreationSource;
}
interface Handoff {
  version: 1;
  nonce: string;
  draft: CreationDraft;
  owner: PlaygroundIdentity | null;
  purpose: 'login' | 'billing' | 'animation';
  createdAt: number;
}
export function createContinuationMemory(now: () => number = Date.now) {
  let record: Handoff | undefined;
  let expiredNonce: string | undefined;
  let attached = false;
  let cancelExpiration: (() => void) | undefined;
  function clear() {
    cancelExpiration?.();
    cancelExpiration = undefined;
    record = undefined;
    expiredNonce = undefined;
  }
  function current() {
    if (record && now() - record.createdAt >= 30 * 60 * 1000) {
      const { nonce } = record;
      clear();
      expiredNonce = nonce;
    }
    return record;
  }
  function scheduleExpiration() {
    cancelExpiration?.();
    cancelExpiration = undefined;
    if (!attached || !record) return;
    cancelExpiration = scheduleDeadline(
      record.createdAt + 30 * 60 * 1000,
      () => {
        current();
        scheduleExpiration();
      },
      now,
    );
  }
  return {
    attach() {
      attached = true;
      scheduleExpiration();
      return () => {
        attached = false;
        clear();
      };
    },
    clear,
    current,
    expired: (nonce: string) => {
      current();
      return expiredNonce === nonce;
    },
    begin(draft: CreationDraft, owner: PlaygroundIdentity | null, purpose: Handoff['purpose']) {
      if (purpose !== 'login' && !owner) return null;
      expiredNonce = undefined;
      record = { version: 1, nonce: crypto.randomUUID(), draft, owner, purpose, createdAt: now() };
      scheduleExpiration();
      return record.nonce;
    },
    identity(previous: PlaygroundIdentity | null, next: PlaygroundIdentity | null) {
      const active = current();
      if (!active) return;
      if (previous && (!next || previous.id !== next.id || previous.issuer !== next.issuer))
        clear();
      else if (
        active.owner &&
        (!next || active.owner.id !== next.id || active.owner.issuer !== next.issuer)
      )
        clear();
      else if (!active.owner && next && active.purpose !== 'login') clear();
    },
    restore(nonce: string, target: CreationDraft['model'], identity: PlaygroundIdentity | null) {
      const active = current();
      if (
        !active ||
        active.nonce !== nonce ||
        JSON.stringify(active.draft.model) !== JSON.stringify(target)
      )
        return null;
      if (
        active.owner &&
        (!identity || active.owner.id !== identity.id || active.owner.issuer !== identity.issuer)
      )
        return null;
      if (!active.owner && identity) {
        if (active.purpose !== 'login') return null;
        active.owner = { ...identity };
      }
      return active.draft;
    },
    consume(nonce: string) {
      if (current()?.nonce === nonce) clear();
    },
  };
}
type Memory = ReturnType<typeof createContinuationMemory>;
const Context = createContext<Memory | null>(null);
export function CreationContinuationProvider({ children }: { children: ReactNode }) {
  const [memory] = useState(createContinuationMemory);
  const { user, status } = useAuth();
  const previous = useRef<PlaygroundIdentity | null>(null);
  const id = user?.id;
  const issuer = user?.issuer;
  useEffect(() => {
    if (status === 'restoring') return;
    const next = id && issuer ? { id, issuer } : null;
    memory.identity(previous.current, next);
    previous.current = next;
  }, [memory, id, issuer, status]);
  useEffect(() => memory.attach(), [memory]);
  return <Context value={memory}>{children}</Context>;
}
export function useCreationContinuation() {
  return useContext(Context);
}
export function useContinuedDraft(model: PlaygroundModel, identity: PlaygroundIdentity | null) {
  const memory = useCreationContinuation();
  const scope = useAccountQueryScope();
  const search = useSearchParams();
  const [continuation] = useState(() => {
    const nonce = search?.get('continuation') ?? null;
    const draft = nonce
      ? memory?.restore(nonce, { id: model.id, slug: model.slug, locale: model.locale }, identity)
      : undefined;
    return { nonce, draft, expired: Boolean(nonce && !draft && memory?.expired(nonce)) };
  });
  const ownerId = identity?.id;
  const issuer = identity?.issuer;
  useEffect(() => {
    if (continuation.draft && continuation.nonce) {
      memory?.consume(continuation.nonce);
      if (ownerId && issuer && scope.owner && sameQueryOwner(scope.owner, { id: ownerId, issuer }))
        void invalidateWallet(scope);
    }
  }, [memory, continuation, ownerId, issuer, scope]);
  return continuation;
}
export function creationContinuationHref(draft: CreationDraft, nonce: string) {
  const query = new URLSearchParams({
    model: draft.model.slug,
    kind: draft.configuration.kind,
    continuation: nonce,
  });
  if (draft.source) query.set('showcase', draft.source.showcaseId);
  const route =
    typeof window !== 'undefined' && window.location.pathname.endsWith('/studio')
      ? '/studio'
      : '/create';
  return `${route}?${query}#studio`;
}
export function CreationReturnLink() {
  const t = useTranslations();
  const locale = useLocale();
  const search = useSearchParams();
  const value = search?.get('creationReturn');
  const safe = value ? getAuthReturnTo(value) : '';
  const href = safe.startsWith('/create?') || safe.startsWith('/studio?') ? safe : null;
  if (!href) return null;
  return (
    <Link
      href={localizedPath(locale, href)}
      prefetch={false}
      className="inline-flex min-h-11 items-center rounded-lg border px-4 text-sm focus-visible:outline-2"
    >
      {t('creation.returnToCreation')}
    </Link>
  );
}

export function rememberCreationReturn(target: string) {
  const current = new URL(window.location.href);
  const destination = new URL(target, current.origin);
  if (
    ['/create', '/studio'].includes(destination.pathname) &&
    current.pathname.endsWith(destination.pathname)
  )
    window.history.replaceState(
      null,
      '',
      `${current.pathname}${destination.search}${destination.hash}`,
    );
}
