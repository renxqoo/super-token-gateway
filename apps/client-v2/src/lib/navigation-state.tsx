'use client';

import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { isRecord } from './validation';

const storageKey = 'oneaster.navigation-state';
const maximumLength = 16_384;
const maximumEntries = 16;
const lifetime = 30_000;

interface NavigationBinding {
  capture: () => unknown;
  restore: (value: unknown) => void;
}

interface NavigationSnapshot {
  version: 1;
  createdAt: number;
  target: string;
  entries: Record<string, unknown>;
}

const NavigationContext = createContext<ReturnType<typeof createNavigationRegistry> | null>(null);
const NavigationScopeContext = createContext('');

export function NavigationStateProvider({
  children,
  navigationKey,
}: {
  children: ReactNode;
  navigationKey?: string;
}) {
  const [registry] = useState(createNavigationRegistry);
  useEffect(() => {
    registry.restore(navigationKey);
  }, [registry, navigationKey]);
  useEffect(() => registry.release, [registry]);
  return <NavigationContext value={registry}>{children}</NavigationContext>;
}

export function NavigationStateScopeProvider({
  scope,
  children,
}: {
  scope: string;
  children: ReactNode;
}) {
  const registry = useContext(NavigationContext);
  useLayoutEffect(() => {
    registry?.enterScope(scope);
  }, [registry, scope]);
  return (
    <NavigationScopeContext value={scope}>
      <Fragment key={scope}>{children}</Fragment>
    </NavigationScopeContext>
  );
}

export function usePrepareNavigation() {
  const registry = useContext(NavigationContext);
  if (!registry) throw new Error('Navigation state provider is unavailable');
  return registry.prepare;
}

export function useNavigationState<T>(
  key: string | undefined,
  initialValue: T,
  isValid: (value: unknown) => value is T,
): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState(initialValue);
  useNavigationBinding(key, {
    capture: () => {
      if (!isValid(value)) throw new Error('Navigation value is invalid');
      return value;
    },
    restore: (candidate) => {
      if (isValid(candidate)) setValue(candidate);
    },
  });
  return [value, setValue];
}

export function useNavigationBinding(key: string | undefined, binding: NavigationBinding) {
  const registry = useContext(NavigationContext);
  const scope = useContext(NavigationScopeContext);
  if (key !== undefined && !/^[a-z][a-z0-9.-]{0,79}$/.test(key))
    throw new Error('Navigation state key is invalid');
  const scopedKey = key !== undefined && scope ? `${scope}:${key}` : key;
  const bindingRef = useRef(binding);
  useLayoutEffect(() => {
    bindingRef.current = binding;
  });
  useLayoutEffect(
    () =>
      scopedKey === undefined
        ? void 0
        : registry?.register(scopedKey, {
            capture: () => bindingRef.current.capture(),
            restore: (value) => bindingRef.current.restore(value),
          }),
    [registry, scopedKey],
  );
}

function createNavigationRegistry() {
  const bindings = new Map<string, NavigationBinding>();
  const pending = new Map<string, unknown>();
  let expiresAt = 0;
  let pendingTarget: string | null = null;
  let currentScope: string | null = null;
  let restored = false;
  let restoredKey: string | undefined;
  function discardPending() {
    pending.clear();
    pendingTarget = null;
    expiresAt = 0;
  }
  function discardForeignScope() {
    if (currentScope === null) return;
    for (const key of pending.keys()) {
      const delimiter = key.lastIndexOf(':');
      const entryScope = delimiter === -1 ? '' : key.slice(0, delimiter);
      if (entryScope && entryScope !== currentScope) pending.delete(key);
    }
  }
  function deliver(key: string, binding: NavigationBinding) {
    if (
      Date.now() >= expiresAt ||
      (pendingTarget !== null && window.location.href !== pendingTarget)
    )
      discardPending();
    if (!pending.has(key)) return;
    const value = pending.get(key);
    pending.delete(key);
    binding.restore(value);
  }
  return {
    enterScope(scope: string) {
      if (scope && !validScope(scope)) throw new Error('Navigation scope is invalid');
      currentScope = scope;
      discardForeignScope();
    },
    register(key: string, binding: NavigationBinding) {
      if (!validKey(key) || bindings.has(key) || bindings.size >= maximumEntries)
        throw new Error('Navigation state registration is invalid');
      bindings.set(key, binding);
      deliver(key, binding);
      return () => {
        if (bindings.get(key) === binding) bindings.delete(key);
      };
    },
    prepare(this: void, target: string) {
      try {
        if (!target.startsWith('/') || target.startsWith('//') || target.length > 2048)
          return false;
        const destination = new URL(target, window.location.origin);
        if (destination.origin !== window.location.origin) return false;
        if (bindings.size === 0) return true;
        const snapshot: NavigationSnapshot = {
          version: 1,
          createdAt: Date.now(),
          target: destination.href,
          entries: Object.fromEntries(
            [...bindings].map(([key, binding]) => [key, binding.capture()]),
          ),
        };
        const serialized = JSON.stringify(snapshot);
        if (serialized.length > maximumLength) return false;
        window.sessionStorage.setItem(storageKey, serialized);
        return true;
      } catch {
        return false;
      }
    },
    restore(navigationKey: string | undefined) {
      if (restored && restoredKey === navigationKey) {
        return;
      }
      restored = true;
      restoredKey = navigationKey;
      discardPending();
      try {
        const serialized = window.sessionStorage.getItem(storageKey);
        if (serialized === null) return;
        window.sessionStorage.removeItem(storageKey);
        if (serialized.length > maximumLength) return;
        const snapshot: unknown = JSON.parse(serialized);
        if (!validSnapshot(snapshot, window.location.href)) return;
        expiresAt = snapshot.createdAt + lifetime;
        pendingTarget = snapshot.target;
        for (const [key, value] of Object.entries(snapshot.entries)) pending.set(key, value);
        discardForeignScope();
        for (const [key, binding] of bindings) deliver(key, binding);
      } catch {
        pending.clear();
      }
    },
    release(this: void) {
      bindings.clear();
    },
  };
}

function validScope(scope: string) {
  return scope.startsWith('account-id:')
    ? /^account-id:[a-f0-9]{4,12288}$/.test(scope) && (scope.length - 11) % 4 === 0
    : /^[a-z][a-z0-9.:-]{0,79}$/.test(scope);
}

function validKey(key: string) {
  const delimiter = key.lastIndexOf(':');
  return delimiter === -1
    ? /^[a-z][a-z0-9.-]{0,79}$/.test(key)
    : validScope(key.slice(0, delimiter)) &&
        /^[a-z][a-z0-9.-]{0,79}$/.test(key.slice(delimiter + 1));
}

function validSnapshot(value: unknown, target: string): value is NavigationSnapshot {
  if (!isRecord(value)) return false;
  const snapshot = value;
  const age = typeof snapshot.createdAt === 'number' ? Date.now() - snapshot.createdAt : NaN;
  if (
    snapshot.version !== 1 ||
    !Number.isFinite(age) ||
    age < 0 ||
    age >= lifetime ||
    snapshot.target !== target ||
    !snapshot.entries ||
    typeof snapshot.entries !== 'object' ||
    Array.isArray(snapshot.entries)
  )
    return false;
  const keys = Object.keys(snapshot.entries);
  return keys.length <= maximumEntries && keys.every(validKey);
}
