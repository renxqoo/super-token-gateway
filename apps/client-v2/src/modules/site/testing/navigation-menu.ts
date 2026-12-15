import type { PublicNavigationMenu } from '../site-contract';

export function publishedNavigationFixture(locale = 'en'): PublicNavigationMenu {
  const labels: Record<string, string[]> = {
    en: ['Home', 'Models', 'Pricing', 'Docs', 'Create'],
    zh: ['首页', '模型', '价格', '文档', '创作'],
    ar: ['الرئيسية', 'النماذج', 'الأسعار', 'المستندات', 'إنشاء'],
  };
  const names = labels[locale] ?? labels.en;
  return {
    id: '10000000-0000-4000-8000-000000000000',
    key: 'site-header',
    versionId: '20000000-0000-4000-8000-000000000000',
    updatedAt: '2026-11-12T00:00:00.000Z',
    items: ['/', '/models', '/pricing', '/docs'].map((path, index) => ({
      id: `30000000-0000-4000-8000-00000000000${index}`,
      link: { kind: 'internal', label: names[index], path },
      target: '_self',
    })),
  };
}
