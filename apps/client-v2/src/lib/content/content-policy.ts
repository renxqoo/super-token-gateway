export const contentBudgets = {
  sitemapShards: 16,
  sitemapMaximumPaths: 50000,
  jsonTimeoutMilliseconds: 5000,
  jsonMaximumBytes: 2 * 1024 * 1024,
  exportTimeoutMilliseconds: 20000,
  exportMaximumBytes: 32 * 1024 * 1024,
  exportMaximumFrameBytes: 256 * 1024,
  exportMaximumItems: 100000,
  exportMaximumParsedBytes: 128 * 1024 * 1024,
} as const;
