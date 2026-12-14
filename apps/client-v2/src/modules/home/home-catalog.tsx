'use client';
import { EndpointPill } from '../../components/ui/endpoint-pill';
import { Tabs } from '@base-ui/react/tabs';
import { useTranslations } from '../../lib/i18n';
import { PublishedLink } from '../site';
import type { PublicHome } from './published-home-contract';
import type { HomeCatalogSection } from './home-catalog-contract';
import { StarterShowcaseCard } from './home-starter-card';
export function HomeCatalog({
  section,
  discovery,
  pricePending = false,
  apiBaseUrl,
}: {
  section: HomeCatalogSection;
  pricePending?: boolean;
  apiBaseUrl?: string | null;
  discovery: PublicHome['discovery'];
}) {
  const t = useTranslations('homeUi.catalog');
  const ui = useTranslations('homeUi');
  const models = new Map(section.models.map((item) => [item.id, item]));
  const groups = discovery.groups.filter((group) => group.models.length);
  if (!groups[0]) return null;
  return (
    <section className="w-full p-3 text-start sm:p-5" id="starter-models">
      <h2 className="sr-only">{discovery.title}</h2>
      <p id="starter-models-description" className="sr-only">
        {discovery.description}
      </p>
      <Tabs.Root
        defaultValue={groups[0].kind}
        className="isolate grid grid-cols-1 gap-y-3 sm:gap-y-4"
      >
        <div className="z-10 col-start-1 row-start-1 flex flex-wrap items-center justify-between gap-3 sm:gap-4">
          <Tabs.List
            className="flex w-full max-w-full items-center justify-between overflow-x-auto rounded-full bg-slate-900/5 p-1 [scrollbar-width:none] sm:w-auto sm:gap-1 dark:bg-white/5"
            aria-label={discovery.title}
            aria-describedby="starter-models-description"
          >
            {groups.map((group) => (
              <Tabs.Tab
                key={group.kind}
                value={group.kind}
                data-label={t(group.kind)}
                className="shrink-0 after:invisible after:block after:h-0 after:overflow-hidden after:font-semibold after:content-[attr(data-label)] rounded-full px-2 py-2 text-xs font-medium whitespace-nowrap text-[#475569] transition-colors hover:text-[#0B0E14] focus-visible:-outline-offset-2 data-active:bg-[#0B0E14] data-active:font-semibold data-active:text-white sm:px-4 sm:py-1.5 sm:text-[13px] dark:text-muted-foreground dark:hover:text-foreground dark:data-active:bg-primary dark:data-active:text-primary-foreground dark:data-active:focus-visible:outline-current"
              >
                {t(group.kind)}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:gap-4">
            {apiBaseUrl && (
              <EndpointPill
                endpoint={apiBaseUrl.replace(/^https?:\/\//u, '')}
                copyValue={apiBaseUrl}
                variant="surface"
                copiedLabel={ui('api.copied')}
                className="max-sm:gap-1 max-sm:px-2 max-sm:text-[11px]"
              />
            )}
            <PublishedLink
              link={discovery.allModelsLink}
              className="py-1 text-xs font-semibold text-brand-teal hover:underline sm:text-[13px]"
            >
              {discovery.allModelsLink.label}{' '}
              <span className="inline-block rtl:rotate-180" aria-hidden="true">
                →
              </span>
            </PublishedLink>
          </div>
        </div>
        {groups.map((group) => (
          <Tabs.Panel
            keepMounted
            key={group.kind}
            value={group.kind}
            render={(props) => <div {...props} hidden={false} aria-hidden={props.inert} />}
            className="col-start-1 row-start-1 row-end-3 -m-3 grid grid-rows-subgrid p-3 sm:-m-5 sm:p-5 lg:has-[>ul>li:nth-child(4)]:row-end-4 lg:has-[>ul>li:nth-child(7)]:row-end-5 [&[inert]]:hidden lg:[&[inert]]:invisible lg:[&[inert]]:grid rounded-[24px] bg-white/95 shadow-[0_24px_64px_rgba(15,23,42,0.12)] ring-1 ring-white backdrop-blur-2xl sm:rounded-[28px] dark:bg-obsidian-elevated/92 dark:shadow-[0_24px_60px_rgba(0,0,0,0.55)] dark:ring-white/10"
          >
            <ul className="row-start-2 -row-end-1 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 lg:grid-rows-subgrid">
              {group.models.map((id, index) => {
                const model = models.get(id);
                return model ? (
                  <StarterShowcaseCard
                    key={id}
                    model={model}
                    index={index}
                    pricePending={pricePending}
                  />
                ) : null;
              })}
            </ul>
          </Tabs.Panel>
        ))}
      </Tabs.Root>
    </section>
  );
}
