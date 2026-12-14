export const homeMedia = ['text', 'image', 'video', 'audio'] as const;

export type HomeMedium = (typeof homeMedia)[number];
