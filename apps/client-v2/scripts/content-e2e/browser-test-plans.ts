const faultFile =
  /(?:^|\/)(?:native-content|content-feedback|agreements|announcements|social-links|navigation-menus)\.spec\.ts$/;
const specFile = /\.spec\.[jt]sx?$/;

export function browserTestPlans(requested: string[]) {
  const performanceFile = /(?:^|\/)query-performance\.spec\.ts$/;
  if (!requested.some((value) => performanceFile.test(value)))
    return functionalBrowserPlans(requested);

  const functional = requested.filter((value) => !performanceFile.test(value));
  const sampling = requested.filter(
    (value) => !specFile.test(value) || performanceFile.test(value),
  );
  return [
    ...(functional.some((value) => specFile.test(value)) ? functionalBrowserPlans(functional) : []),
    [...sampling, '--config=playwright.performance.config.ts'],
  ];
}

function functionalBrowserPlans(requested: string[]) {
  const verificationFile = /(?:^|\/)auth-turnstile\.spec\.ts$/;
  const verification = requested.filter((value) => verificationFile.test(value));
  if (verification.length > 0) {
    const verificationPlan = [
      ...requested.filter((value) => !specFile.test(value) || verificationFile.test(value)),
      '--config=playwright.turnstile.config.ts',
    ];
    const regular = requested.filter((value) => !verificationFile.test(value));
    return regular.some((value) => specFile.test(value))
      ? [...regularBrowserPlans(regular), verificationPlan]
      : [verificationPlan];
  }
  const plans = regularBrowserPlans(requested);
  return requested.length === 0 ? [...plans, ['--config=playwright.turnstile.config.ts']] : plans;
}

function regularBrowserPlans(requested: string[]) {
  const focused = requested.some(
    (value) => specFile.test(value) || /^--(?:grep|project|list)/.test(value),
  );
  const args =
    focused && !requested.includes('--no-deps') ? [...requested, '--no-deps'] : requested;
  const mixed =
    args.some((value) => faultFile.test(value)) &&
    args.some((value) => specFile.test(value) && !faultFile.test(value));
  if (!mixed || args.some((value) => /^--project(?:=|$)/.test(value))) return [args];
  return [
    args.filter((value) => !faultFile.test(value)),
    args.filter((value) => !specFile.test(value) || faultFile.test(value)),
  ];
}
