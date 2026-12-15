'use client';

import { usePathname } from '../../../lib/navigation';
import { ConsolePageSkeleton } from '../../../modules/console';

export default function Loading() {
  return <ConsolePageSkeleton pathname={usePathname()} />;
}
