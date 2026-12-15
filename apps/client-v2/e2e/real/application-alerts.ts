export function applicationAlerts(elements: Element[]) {
  return elements
    .filter((element) => {
      const root = element.getRootNode();
      return !(root instanceof ShadowRoot && root.host.tagName === 'NEXT-ROUTE-ANNOUNCER');
    })
    .map((element) => element.textContent);
}
