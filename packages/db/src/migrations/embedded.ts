import m0001 from "./0001_v6_baseline.sql" with { type: "text" };
import m0002 from "./0002_v6_business_parity.sql" with { type: "text" };
import m0003 from "./0003_v6_api_key_revocation.sql" with { type: "text" };
import m0004 from "./0004_v6_perf_10x.sql" with { type: "text" };
import m0005 from "./0005_v6_brin_and_autovacuum.sql" with { type: "text" };
import m0006 from "./0006_v6_risk_control.sql" with { type: "text" };
import m0007 from "./0007_v6_customer_domain_and_enterprise_onboarding.sql" with { type: "text" };
import m0008 from "./0008_v6_field_trial_hardening.sql" with { type: "text" };
import m0009 from "./0009_v6_price_version_lifecycle.sql" with { type: "text" };
import m0010 from "./0010_v6_deep_review_hardening.sql" with { type: "text" };
import m0011 from "./0011_v6_integrity_and_pricing_hardening.sql" with { type: "text" };

export const EMBEDDED_MIGRATION_SOURCES: Readonly<Record<string, string>> = {
  "./migrations/0001_v6_baseline.sql": m0001,
  "./migrations/0002_v6_business_parity.sql": m0002,
  "./migrations/0003_v6_api_key_revocation.sql": m0003,
  "./migrations/0004_v6_perf_10x.sql": m0004,
  "./migrations/0005_v6_brin_and_autovacuum.sql": m0005,
  "./migrations/0006_v6_risk_control.sql": m0006,
  "./migrations/0007_v6_customer_domain_and_enterprise_onboarding.sql": m0007,
  "./migrations/0008_v6_field_trial_hardening.sql": m0008,
  "./migrations/0009_v6_price_version_lifecycle.sql": m0009,
  "./migrations/0010_v6_deep_review_hardening.sql": m0010,
  "./migrations/0011_v6_integrity_and_pricing_hardening.sql": m0011,
};
