'use server';

import {
  createAlertRule,
  deleteAlertRule,
  readAccountPreferences,
  readAlertsSnapshot,
  runConsoleQuery,
  testAlertRule,
  updateAccountPreferences,
  updateAlertRule,
  type AlertRuleKind,
  type ConsoleOwner,
  type ProviderSortPreference,
} from '../../modules/console/service/server';

export async function refreshAlertsAction(owner: ConsoleOwner) {
  return runConsoleQuery((request) => readAlertsSnapshot(request), false, owner);
}

export async function createAlertAction(
  owner: ConsoleOwner,
  input: { kind: AlertRuleKind; thresholdUsd: string; webhookUrl?: string; enabled?: boolean },
) {
  return runConsoleQuery((request) => createAlertRule(request, input), true, owner);
}

export async function toggleAlertAction(owner: ConsoleOwner, ruleId: string, enabled: boolean) {
  return runConsoleQuery((request) => updateAlertRule(request, ruleId, { enabled }), true, owner);
}

export async function deleteAlertAction(owner: ConsoleOwner, ruleId: string) {
  return runConsoleQuery((request) => deleteAlertRule(request, ruleId), true, owner);
}

export async function testAlertAction(owner: ConsoleOwner, ruleId: string) {
  return runConsoleQuery((request) => testAlertRule(request, ruleId), true, owner);
}

export async function refreshPreferencesAction(owner: ConsoleOwner) {
  return runConsoleQuery((request) => readAccountPreferences(request), false, owner);
}

export async function savePreferencesAction(
  owner: ConsoleOwner,
  input: {
    defaultProviderSort: ProviderSortPreference;
    allowedProviders: string[];
    ignoredProviders: string[];
    fallbackModels: string[];
    zdrOnly: boolean;
  },
) {
  return runConsoleQuery((request) => updateAccountPreferences(request, input), true, owner);
}
