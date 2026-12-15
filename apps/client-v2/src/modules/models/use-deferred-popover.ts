'use client';

import { useEffect, useMemo, useState, type ComponentType, type RefObject } from 'react';
import { createDeferredPopover, initialPopoverResource } from './create-deferred-popover';

export function useDeferredPopover<Props>(
  load: () => Promise<{ default: ComponentType<Props> }>,
  trigger: RefObject<HTMLButtonElement | null>,
) {
  const [resource, setResource] = useState(initialPopoverResource<Props>);
  const controller = useMemo(
    () => createDeferredPopover({ load, update: setResource }),
    [load, setResource],
  );
  useEffect(() => controller.attach(trigger.current), [controller, trigger]);
  return { ...resource, load: controller.load };
}
