import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import { Icon } from '../../components/ui/icon';
import type { AuthMode } from './auth-form';

export interface AuthShowcaseRate {
  id: string;
  label: string;
  price: string;
  discount: string;
}

const UNIFIED_ROUTES = [
  { protocol: 'OpenAI SDK', path: '/v1/chat/completions', badge: 'LLM & Vision' },
  { protocol: 'Anthropic SDK', path: '/v1/messages', badge: 'Claude & Agents' },
  { protocol: 'Media Gateway', path: '/v1/images · /v1/videos', badge: 'Async & Sync' },
] as const;

const WORKSPACE_FEATURES = ['models', 'keys', 'insights'] as const;

export function AuthShowcase({
  mode = 'login',
  rates = [],
}: {
  mode?: AuthMode;
  rates?: readonly AuthShowcaseRate[];
}) {
  const t = useTranslations('auth');
  const p = useTranslations('authPage');
  const isLogin = mode === 'login';
  return (
    <aside className="hidden bg-card p-4 lg:flex">
      <div className="relative flex h-full min-h-[600px] w-full flex-col justify-between overflow-hidden rounded-[26px] bg-[#0C0F10] dark:bg-obsidian p-7 sm:p-8">
        <img
          src="/assets/v1/auth-alpine.jpg"
          alt=""
          className="pointer-events-none absolute inset-0 size-full object-cover object-center"
        />
        <div
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-0',
            isLogin
              ? 'bg-gradient-to-t from-[#0C0F10]/95 via-[#0C0F10]/50 to-transparent'
              : 'bg-[linear-gradient(180deg,rgba(11,14,20,0.05)_0%,rgba(11,14,20,0.15)_45%,rgba(11,14,20,0.78)_78%,rgba(11,14,20,0.92)_100%)]',
          )}
        />

        <div className="relative z-10 flex items-start">
          <div
            className={cn(
              'inline-flex items-center rounded-full bg-white/85 py-2 text-[#0C0F10] dark:text-primary-foreground shadow-sm backdrop-blur-md',
              isLogin
                ? 'gap-2.5 px-4 text-[13px] font-medium'
                : 'gap-2 px-3.5 text-[12.5px] font-semibold',
            )}
          >
            <span
              className={cn(
                'size-2 shrink-0 rounded-full',
                isLogin ? 'bg-tertiary-container dark:bg-obsidian' : 'bg-[#059669]',
              )}
            />
            <span>{isLogin ? p('loginShowcaseBadge') : p('registerShowcaseBadge')}</span>
          </div>
        </div>

        <div className="relative z-10 mt-auto">
          {isLogin ? (
            <div className="mb-7 rounded-2xl border border-white/10 bg-[#0C0F10]/75 dark:bg-obsidian/75 p-5 shadow-xl backdrop-blur-md">
              <div className="mb-3.5 flex items-center justify-between border-b border-white/10 pb-3.5">
                <span className="font-mono-tabular text-[11px] font-semibold tracking-[0.08em] text-white/60 uppercase">
                  {p('loginShowcaseCardEyebrow')}
                </span>
                <div className="flex items-center gap-2">
                  <span className="size-2 rounded-full bg-emerald-400" />
                  <span className="font-mono-tabular text-[12px] text-white/90" dir="ltr">
                    api.oneaster.ai/v1
                  </span>
                </div>
              </div>
              <div className="font-mono-tabular space-y-2.5 text-[13px]">
                {rates.length > 0
                  ? rates.map((rate) => (
                      <div key={rate.id} className="flex items-center justify-between gap-3">
                        <span className="truncate text-white/90">{rate.label}</span>
                        <div className="flex shrink-0 items-center gap-2.5" dir="ltr">
                          <span className="text-white/75">{rate.price}</span>
                          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11.5px] font-semibold text-emerald-700">
                            {rate.discount}
                          </span>
                        </div>
                      </div>
                    ))
                  : UNIFIED_ROUTES.map((route) => (
                      <div key={route.protocol} className="flex items-center justify-between gap-3">
                        <span className="truncate text-white/90">{route.protocol}</span>
                        <div className="flex shrink-0 items-center gap-2.5" dir="ltr">
                          <span className="text-[12px] text-white/75">{route.path}</span>
                          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11.5px] font-semibold text-emerald-700">
                            {route.badge}
                          </span>
                        </div>
                      </div>
                    ))}
              </div>
            </div>
          ) : (
            <div className="mb-6 rounded-2xl border border-white/10 bg-[#0B0E14]/72 dark:bg-obsidian/72 p-5 backdrop-blur-md">
              <p className="font-mono-tabular mb-3.5 text-[11px] font-semibold tracking-widest text-white/60 uppercase">
                {p('registerShowcaseCardEyebrow')}
              </p>
              <ul className="space-y-2.5">
                {WORKSPACE_FEATURES.map((feature) => (
                  <li
                    key={feature}
                    className="flex items-start gap-2.5 text-[14px] leading-snug text-white/90"
                  >
                    <Icon
                      name="check-circle"
                      className="mt-0.5 shrink-0 text-[#10B981] [&_svg]:size-[18px]"
                    />
                    <span>{p(`registerShowcaseFeatures.${feature}`)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <h2
              className={cn(
                'font-heading text-[32px] leading-[1.18] font-semibold text-white',
                isLogin ? 'mb-3 tracking-[-0.025em]' : 'mb-2.5 tracking-[-0.02em]',
              )}
            >
              {isLogin ? t('showcase.title') : p('registerShowcaseTitle')}
            </h2>
            <p
              className={cn(
                'text-[14.5px] text-white/85',
                isLogin ? 'max-w-[490px] leading-[1.55]' : 'max-w-[480px] leading-relaxed',
              )}
            >
              {isLogin ? p('loginShowcaseDescription') : p('registerShowcaseDescription')}
            </p>
          </div>
        </div>
      </div>
    </aside>
  );
}
