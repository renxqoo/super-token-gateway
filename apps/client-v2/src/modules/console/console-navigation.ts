import type { ConsoleSection } from './routes';

export type ConsoleNavGroupKey = 'workspaceGroup' | 'financeGroup' | 'orgGroup' | 'supportGroup';

export interface ConsoleNavItem {
  section: ConsoleSection;
  icon: string;
}

export const consoleNavigationGroups: readonly {
  groupKey: ConsoleNavGroupKey;
  items: readonly ConsoleNavItem[];
}[] = [
  {
    groupKey: 'workspaceGroup',
    items: [
      { section: 'dashboard', icon: 'layout-dashboard' },
      { section: 'usage', icon: 'chart' },
      { section: 'keys', icon: 'key' },
      { section: 'preferences', icon: 'sliders' },
    ],
  },
  {
    groupKey: 'financeGroup',
    items: [
      { section: 'billing', icon: 'wallet' },
      { section: 'alerts', icon: 'bell' },
    ],
  },
  {
    groupKey: 'orgGroup',
    items: [{ section: 'teams', icon: 'layers' }],
  },
  {
    groupKey: 'supportGroup',
    items: [{ section: 'support', icon: 'mail' }],
  },
];

export const consoleNavigation: ConsoleNavItem[] = consoleNavigationGroups.flatMap(
  (group) => group.items,
);
