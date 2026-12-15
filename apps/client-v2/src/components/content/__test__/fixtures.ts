export function text(value = 'Content') {
  return { type: 'text', text: value };
}
export function element(
  type: string,
  children: unknown[] = [],
  fields: Record<string, unknown> = {},
) {
  return { type, children, ...fields };
}
export function document(...children: unknown[]) {
  return { version: 1, children };
}
export function link(url: unknown) {
  return { type: 'link', url, children: [text('Link')] };
}
