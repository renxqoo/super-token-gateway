import { useLayoutEffect, type ReactNode } from 'react';
import {
  AccountQueryProvider,
  QueryFocusBridge,
  useAccountQueryScope,
} from '../../../../lib/query';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { identitySource } from './support-fixture';

export function supportHarness(source = identitySource()) {
  let current: ReturnType<typeof useAccountQueryScope> | undefined;
  function Capture() {
    const scope = useAccountQueryScope();
    useLayoutEffect(() => {
      current = scope;
    }, [scope]);
    return null;
  }
  function Provider({ children }: { children: ReactNode }) {
    return (
      <ConsoleTestProvider>
        <AccountQueryProvider source={source}>
          <QueryFocusBridge />
          <Capture />
          {children}
        </AccountQueryProvider>
      </ConsoleTestProvider>
    );
  }
  return {
    source,
    Provider,
    scope: () => {
      if (!current) throw new Error('No support scope');
      return current;
    },
  };
}
