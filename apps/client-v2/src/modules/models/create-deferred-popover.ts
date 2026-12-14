import type { ComponentType } from 'react';

export interface DeferredPopoverResource<Props> {
  Component: ComponentType<Props> | null;
  loading: boolean;
  failed: boolean;
}
interface Session<Props> {
  load: () => Promise<{ default: ComponentType<Props> }>;
  update: (resource: DeferredPopoverResource<Props>) => void;
  active: boolean;
  loading: boolean;
  loaded: boolean;
  generation: number;
  observer?: IntersectionObserver;
}
export function initialPopoverResource<Props>(): DeferredPopoverResource<Props> {
  return { Component: null, loading: false, failed: false };
}
export function createDeferredPopover<Props>(options: Pick<Session<Props>, 'load' | 'update'>) {
  const session: Session<Props> = {
    ...options,
    active: false,
    loading: false,
    loaded: false,
    generation: 0,
  };
  return {
    attach: (target: HTMLButtonElement | null) => attach(session, target),
    load: () => load(session),
  };
}
function fail<Props>(session: Session<Props>, request: number) {
  if (!session.active || session.generation !== request) return;
  session.generation++;
  session.loading = false;
  session.update({ ...initialPopoverResource<Props>(), failed: true });
}
function complete<Props>(
  session: Session<Props>,
  request: number,
  module: Awaited<ReturnType<Session<Props>['load']>> | null,
) {
  if (!module || !session.active || session.generation !== request) return;
  session.loading = false;
  session.loaded = true;
  session.observer?.disconnect();
  session.update({ Component: module.default, loading: false, failed: false });
}
function load<Props>(session: Session<Props>) {
  if (!session.active || session.loaded || session.loading) return;
  session.loading = true;
  const request = ++session.generation;
  session.update({ ...initialPopoverResource<Props>(), loading: true });
  void Promise.resolve()
    .then(() => (session.active && session.generation === request ? session.load() : null))
    .then(
      (module) => complete(session, request, module),
      () => fail(session, request),
    );
}
function attach<Props>(session: Session<Props>, target: HTMLButtonElement | null) {
  session.active = true;
  if (target && typeof IntersectionObserver === 'function') {
    session.observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        session.observer?.disconnect();
        load(session);
      },
      { rootMargin: '400px' },
    );
    session.observer.observe(target);
  }
  return () => {
    session.active = false;
    session.generation++;
    session.loading = false;
    session.observer?.disconnect();
  };
}
