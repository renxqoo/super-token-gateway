export function scheduleDeadline(
  deadline: number,
  expire: () => void,
  now: () => number = Date.now,
) {
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function check() {
    if (!active) return;
    const remaining = deadline - now();
    if (remaining <= 0) {
      active = false;
      expire();
    } else if (Number.isFinite(remaining)) {
      timer = setTimeout(check, Math.min(remaining, 2147483647));
    }
  }
  check();
  return () => {
    active = false;
    clearTimeout(timer);
  };
}
