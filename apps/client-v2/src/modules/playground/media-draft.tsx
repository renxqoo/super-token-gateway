'use client';

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
  type FormEventHandler,
} from 'react';

export const MediaDraftEdit = createContext<(() => AbortSignal) | null>(null);

export function useMediaDraftEdit() {
  return useContext(MediaDraftEdit);
}

export function useMediaDraftCancellation(cancelRequest: () => void) {
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  return function edit() {
    cancelRequest();
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    return controller.signal;
  };
}

export function mediaDraftSignal(signal: AbortSignal, draft?: AbortSignal) {
  return draft ? AbortSignal.any([signal, draft]) : signal;
}

export function MediaDraftForm({
  children,
  onSubmit,
}: {
  children: ReactNode;
  onSubmit: FormEventHandler<HTMLFormElement>;
}) {
  const edit = useMediaDraftEdit();
  return (
    <form
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onSubmit={onSubmit}
      onChangeCapture={() => edit?.()}
      onClickCapture={(event) => {
        if (event.target instanceof HTMLInputElement && event.target.type === 'file') edit?.();
      }}
    >
      {children}
    </form>
  );
}
