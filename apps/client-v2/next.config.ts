import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';
import { SERVER_ACTION_BODY_LIMIT_BYTES } from './src/lib/config/server-action-limit';
import { readSiteOrigin } from './src/lib/config/site-origin';
import { parseContentOrigin } from './src/lib/content/content-origin';

const legacyEnglishPrefix = '/:english((?:[eE]|%65|%45)(?:[nN]|%[46][eE]))';
const htmlLimitedBots =
  /[\w-]+-Google|Google-[\w-]+|Googlebot|Chrome-Lighthouse|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare|quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|Applebot-Extended|facebookexternalhit|facebookcatalog|Twitterbot|LinkedInBot|Slackbot|Discordbot|WhatsApp|SkypeUriPreview|TelegramBot|Yeti|googleweblight|GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-SearchBot|Claude-Web|anthropic-ai|PerplexityBot|Perplexity-User|Meta-ExternalAgent|Meta-ExternalFetcher|Google-Extended|Amazonbot|Bytespider|CCBot|YouBot|MistralAI-User/i;
const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');
const config: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  htmlLimitedBots,
  distDir: process.env.ONEASTER_E2E_CONTENT === '1' ? '.next/e2e' : '.next',
  env: {
    ONEASTER_SITE_ORIGIN: readSiteOrigin() ?? '',
    ONEASTER_BUILT_CONTENT_ORIGIN: parseContentOrigin(process.env.ONEASTER_CONTENT_ORIGIN) ?? '',
  },
  turbopack: { root: process.cwd() },
  skipProxyUrlNormalize: true,
  skipTrailingSlashRedirect: true,
  headers: () => [
    {
      source: '/assets/:path*',
      headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
    },
    {
      source: '/:icon(favicon\\.svg|oneaster-logo\\.svg)',
      headers: [
        { key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' },
      ],
    },
    {
      source: '/:doc(terms|privacy|cookie|terms\\.zh|privacy\\.zh|cookie\\.zh)\\.md',
      headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }],
    },
    {
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-DNS-Prefetch-Control', value: 'on' },
      ],
    },
  ],
  redirects: () => [
    ...['/docs/:path*/', '/docs/:path*'].map((path) => ({
      source: `${legacyEnglishPrefix}${path}`,
      destination: 'https://docs.oneaster.ai/en',
      permanent: true,
    })),
    { source: `${legacyEnglishPrefix}/`, destination: '/', permanent: true },
    { source: legacyEnglishPrefix, destination: '/', permanent: true },
    { source: `${legacyEnglishPrefix}/:path+/`, destination: '/:path+', permanent: true },
    { source: `${legacyEnglishPrefix}/:path+`, destination: '/:path+', permanent: true },
    { source: '/:path+/', destination: '/:path+', permanent: true },
  ],
  rewrites: () => [
    {
      source: '/sitemap-:file(pages|model|blog|[0-9]|1[0-5])\\.xml',
      destination: '/sitemap/:file.xml',
    },
  ],
  devIndicators: false,
  logging: {
    serverFunctions: false,
    incomingRequests: { ignore: [/^\/oauth\/github\/?(?:\?|$)/] },
  },
  experimental: {
    agentUpgrade: 'security',
    inlineCss: true,
    optimizePackageImports: ['lucide-react', '@base-ui/react', 'recharts'],
    serverActions: { bodySizeLimit: SERVER_ACTION_BODY_LIMIT_BYTES },
    turbopackFileSystemCacheForDev: process.env.ONEASTER_E2E_CONTENT !== '1',
  },
  allowedDevOrigins: ['192.168.110.207', '127.0.0.1'],
};

export default withNextIntl(config);
