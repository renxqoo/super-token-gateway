import { describe, expect, test } from "bun:test";
import {
  classifyGatewayCreditSync,
  defaultPlatformCreditPolicy,
  resolveEffectiveAccountCreditPolicy,
  resolveWalletCreditMetadata,
  type AccountCreditPolicyRecord,
  type GatewayWalletState,
  type PlatformDefaultCreditPolicy,
} from "../credit-policy.ts";

function makeDefault(
  overrides: Partial<PlatformDefaultCreditPolicy> = {},
): PlatformDefaultCreditPolicy {
  return {
    ...defaultPlatformCreditPolicy("USD"),
    defaultCreditLimitAtoms: "5000000000000000000",
    defaultWalletPolicy: "CASH_FIRST",
    revision: 2,
    ...overrides,
  };
}

function makeAccountPolicy(
  overrides: Partial<AccountCreditPolicyRecord> = {},
): AccountCreditPolicyRecord {
  return {
    billingAccountId: "00000000-0000-4000-8000-000000000001",
    creditLimitMode: "INHERIT",
    customCreditLimitAtoms: null,
    walletPolicyMode: "INHERIT",
    customWalletPolicy: null,
    desiredRevision: 1,
    syncedRevision: 1,
    appliedDefaultRevision: 1,
    lastSyncedGatewayVersion: "1",
    syncStatus: "SYNCED",
    lastSyncError: null,
    gatewayWrite: null,
    enterpriseResetPending: false,
    updatedBy: null,
    updatedAt: new Date("2026-12-05T00:00:00.000Z"),
    ...overrides,
  };
}

function makeWallet(overrides: Partial<GatewayWalletState> = {}): GatewayWalletState {
  return {
    credit_limit_atoms: "1000000000000000000",
    policy: "GIFT_FIRST",
    credit_policy_version: "1",
    debt_atoms: "0",
    freeze_reason: null,
    ...overrides,
  };
}

describe("resolveEffectiveAccountCreditPolicy", () => {
  test("inherits both credit limit and wallet policy when no account row exists", () => {
    const resolved = resolveEffectiveAccountCreditPolicy({
      enterpriseManaged: false,
      accountPolicy: null,
      platformDefault: makeDefault(),
    });
    expect(resolved).toEqual({
      creditLimitMode: "INHERIT",
      walletPolicyMode: "INHERIT",
      creditLimitAtoms: "5000000000000000000",
      walletPolicy: "CASH_FIRST",
      platformDefaultCreditLimitAtoms: "5000000000000000000",
      platformDefaultWalletPolicy: "CASH_FIRST",
      defaultRevision: 2,
    });
  });

  test("preserves explicit CUSTOM zero credit limit even when platform default is positive", () => {
    const resolved = resolveEffectiveAccountCreditPolicy({
      enterpriseManaged: false,
      accountPolicy: makeAccountPolicy({
        creditLimitMode: "CUSTOM",
        customCreditLimitAtoms: "0",
        walletPolicyMode: "INHERIT",
      }),
      platformDefault: makeDefault(),
    });
    expect(resolved.creditLimitMode).toBe("CUSTOM");
    expect(resolved.creditLimitAtoms).toBe("0");
    expect(resolved.walletPolicyMode).toBe("INHERIT");
    expect(resolved.walletPolicy).toBe("CASH_FIRST");
  });

  test("resolves custom credit limit independently from inherited wallet policy and vice versa", () => {
    const resolved = resolveEffectiveAccountCreditPolicy({
      enterpriseManaged: false,
      accountPolicy: makeAccountPolicy({
        creditLimitMode: "INHERIT",
        walletPolicyMode: "CUSTOM",
        customWalletPolicy: "EARLIEST_EXPIRY",
      }),
      platformDefault: makeDefault(),
    });
    expect(resolved.creditLimitAtoms).toBe("5000000000000000000");
    expect(resolved.walletPolicy).toBe("EARLIEST_EXPIRY");
  });

  test("forces enterprise accounts to zero credit limit while preserving wallet policy resolution", () => {
    const resolved = resolveEffectiveAccountCreditPolicy({
      enterpriseManaged: true,
      accountPolicy: makeAccountPolicy({
        creditLimitMode: "INHERIT",
        walletPolicyMode: "INHERIT",
      }),
      platformDefault: makeDefault(),
    });
    expect(resolved.creditLimitAtoms).toBe("0");
    expect(resolved.walletPolicy).toBe("CASH_FIRST");
  });
});

describe("classifyGatewayCreditSync", () => {
  test("adopts legacy synced account as CUSTOM when gateway version is non-zero and Console never recorded a version", () => {
    const decision = classifyGatewayCreditSync({
      gatewaySynced: true,
      enterpriseManaged: false,
      accountPolicy: makeAccountPolicy({
        appliedDefaultRevision: 0,
        lastSyncedGatewayVersion: null,
        syncStatus: "PENDING",
      }),
      platformDefault: makeDefault(),
      gatewayWallet: makeWallet({
        credit_limit_atoms: "20000000000000000000",
        policy: "EARLIEST_EXPIRY",
        credit_policy_version: "3",
      }),
    });
    expect(decision).toEqual({
      action: "ADOPT_CUSTOM",
      customLimit: "20000000000000000000",
      customPolicy: "EARLIEST_EXPIRY",
    });
  });

  test("updates legacy synced account when gateway version is still 0", () => {
    const decision = classifyGatewayCreditSync({
      gatewaySynced: true,
      enterpriseManaged: false,
      accountPolicy: makeAccountPolicy({
        appliedDefaultRevision: 0,
        lastSyncedGatewayVersion: null,
        syncStatus: "PENDING",
      }),
      platformDefault: makeDefault(),
      gatewayWallet: makeWallet({
        credit_limit_atoms: "0",
        policy: "GIFT_FIRST",
        credit_policy_version: "0",
      }),
    });
    expect(decision).toEqual({
      action: "UPDATE",
      expectedVersion: "0",
      creditLimitAtoms: "5000000000000000000",
      policy: "CASH_FIRST",
    });
  });

  test("detects an unowned version change even when the external write exactly matches the next default", () => {
    const decision = classifyGatewayCreditSync({
      gatewaySynced: true,
      enterpriseManaged: false,
      accountPolicy: makeAccountPolicy({
        lastSyncedGatewayVersion: "1",
        appliedDefaultRevision: 1,
        syncStatus: "SYNCED",
      }),
      platformDefault: makeDefault({ revision: 2 }),
      gatewayWallet: makeWallet({
        credit_limit_atoms: "5000000000000000000",
        policy: "CASH_FIRST",
        credit_policy_version: "2",
      }),
    });
    expect(decision.action).toBe("CONFLICT");
  });

  test("reports CONFLICT when gateway version bumped while Console had no pending change", () => {
    const decision = classifyGatewayCreditSync({
      gatewaySynced: true,
      enterpriseManaged: false,
      accountPolicy: makeAccountPolicy({
        lastSyncedGatewayVersion: "1",
        appliedDefaultRevision: 2,
        syncStatus: "SYNCED",
      }),
      platformDefault: makeDefault({ revision: 2 }),
      gatewayWallet: makeWallet({
        credit_limit_atoms: "5000000000000000000",
        policy: "CASH_FIRST",
        credit_policy_version: "2",
      }),
    });
    expect(decision.action).toBe("CONFLICT");
  });

  test("reports CONFLICT instead of overwriting when gateway version drifted externally to different values", () => {
    const decision = classifyGatewayCreditSync({
      gatewaySynced: true,
      enterpriseManaged: false,
      accountPolicy: makeAccountPolicy({
        lastSyncedGatewayVersion: "1",
        appliedDefaultRevision: 1,
      }),
      platformDefault: makeDefault(),
      gatewayWallet: makeWallet({
        credit_limit_atoms: "9000000000000000000",
        policy: "EARLIEST_EXPIRY",
        credit_policy_version: "4",
      }),
    });
    expect(decision.action).toBe("CONFLICT");
  });

  test("pins indebted INHERIT account as CUSTOM when lowering default with pinIfIndebted enabled", () => {
    const decision = classifyGatewayCreditSync({
      gatewaySynced: true,
      enterpriseManaged: false,
      accountPolicy: makeAccountPolicy({
        creditLimitMode: "INHERIT",
        walletPolicyMode: "INHERIT",
        lastSyncedGatewayVersion: "1",
        appliedDefaultRevision: 1,
      }),
      platformDefault: makeDefault({
        debtPolicy: "PIN_INDEBTED_AS_CUSTOM",
        defaultCreditLimitAtoms: "1000000000000000000",
        defaultWalletPolicy: "GIFT_FIRST",
        revision: 3,
      }),
      gatewayWallet: makeWallet({
        credit_limit_atoms: "5000000000000000000",
        policy: "GIFT_FIRST",
        credit_policy_version: "1",
        debt_atoms: "3000000000000000000",
      }),
    });
    expect(decision).toEqual({
      action: "PIN_CUSTOM",
      customLimit: "5000000000000000000",
      nextPolicy: "GIFT_FIRST",
      needsPolicyUpdate: false,
      expectedVersion: "1",
    });
  });

  test("lowers indebted INHERIT account when pinIfIndebted is false so gateway enforces freeze", () => {
    const decision = classifyGatewayCreditSync({
      gatewaySynced: true,
      enterpriseManaged: false,
      accountPolicy: makeAccountPolicy({
        creditLimitMode: "INHERIT",
        walletPolicyMode: "INHERIT",
        lastSyncedGatewayVersion: "1",
        appliedDefaultRevision: 1,
      }),
      platformDefault: makeDefault({
        defaultCreditLimitAtoms: "1000000000000000000",
        defaultWalletPolicy: "GIFT_FIRST",
        revision: 3,
      }),
      gatewayWallet: makeWallet({
        credit_limit_atoms: "5000000000000000000",
        policy: "GIFT_FIRST",
        credit_policy_version: "1",
        debt_atoms: "3000000000000000000",
      }),
    });
    expect(decision).toEqual({
      action: "UPDATE",
      expectedVersion: "1",
      creditLimitAtoms: "1000000000000000000",
      policy: "GIFT_FIRST",
    });
  });

  test("symptom: legacy enterprise account with non-zero gateway credit flags CONFLICT instead of ADOPT_CUSTOM", () => {
    const decision = classifyGatewayCreditSync({
      gatewaySynced: true,
      enterpriseManaged: true,
      accountPolicy: null,
      platformDefault: makeDefault(),
      gatewayWallet: makeWallet({
        credit_limit_atoms: "50000000000000000000",
        policy: "GIFT_FIRST",
        credit_policy_version: "1",
      }),
    });
    expect(decision.action).toBe("CONFLICT");
  });

  test.each(["5000000000000000000", "10000000000000000000"])(
    "external limit %s cannot become a personal override during a pending default revision",
    (externalLimit) => {
      const decision = classifyGatewayCreditSync({
        gatewaySynced: true,
        enterpriseManaged: false,
        accountPolicy: makeAccountPolicy({
          creditLimitMode: "INHERIT",
          walletPolicyMode: "INHERIT",
          lastSyncedGatewayVersion: "1",
          appliedDefaultRevision: 1,
          syncStatus: "FAILED",
        }),
        platformDefault: makeDefault({
          debtPolicy: "PIN_INDEBTED_AS_CUSTOM",
          defaultCreditLimitAtoms: "4000000000000000000",
          defaultWalletPolicy: "CASH_FIRST",
          revision: 2,
        }),
        gatewayWallet: makeWallet({
          credit_limit_atoms: externalLimit,
          policy: "CASH_FIRST",
          credit_policy_version: "2",
          debt_atoms: "6000000000000000000",
        }),
      });
      expect(decision.action).toBe("CONFLICT");
    },
  );

  test("symptom: failed-sync placeholder with null lastSyncedGatewayVersion still reports unadopted legacy custom mode", () => {
    const meta = resolveWalletCreditMetadata({
      enterpriseManaged: false,
      gatewaySynced: true,
      gatewayVersion: "2",
      accountPolicy: makeAccountPolicy({
        creditLimitMode: "INHERIT",
        walletPolicyMode: "INHERIT",
        lastSyncedGatewayVersion: null,
        syncStatus: "FAILED",
      }),
      platformDefault: makeDefault(),
    });
    expect(meta.creditLimitMode).toBe("CUSTOM");
    expect(meta.walletPolicyMode).toBe("CUSTOM");
    expect(meta.creditSyncStatus).toBe("FAILED");
  });
});
