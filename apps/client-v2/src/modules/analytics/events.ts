const publicPages = new Map([
  ['/', 'home'],
  ['/models', 'catalog'],
  ['/pricing', 'pricing'],
  ['/blog', 'blog'],
  ['/about', 'about'],
  ['/coding-agents', 'coding_agents'],
  ['/cli-mcp', 'cli_mcp'],
  ['/creative-hub', 'creative_hub'],
] as const);

export function publicPage(path: string) {
  if (/^\/models\/[^/]+$/.test(path)) return 'model';
  if (/^\/blog\/[^/]+$/.test(path)) return 'article';
  if (/^\/legal\/[^/]+$/.test(path)) return 'legal';
  for (const [route, page] of publicPages) if (path === route) return page;
  return null;
}

type Page = NonNullable<ReturnType<typeof publicPage>>;
interface PageEvent {
  event: 'oneaster_page_view';
  page: Page;
}

export interface AnalyticsAdapter {
  send: (event: PageEvent) => void;
}

export function createAnalytics(adapters: readonly AnalyticsAdapter[], allowed: () => boolean) {
  return {
    track(event: PageEvent['event'], { page }: Pick<PageEvent, 'page'>) {
      if (!allowed()) return;
      for (const adapter of adapters) {
        try {
          adapter.send({ event, page });
        } catch {
          continue;
        }
      }
    },
  };
}
