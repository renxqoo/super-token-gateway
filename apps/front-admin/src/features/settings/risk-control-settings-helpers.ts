export function parseRiskControlSettingsInput(input: {
  defaultOrgRpm: string
  defaultOrgTpm: string
  authFailLimit: string
  authBlockSec: string
  ipRpmLimit: string
}) {
  const authFail = Number(input.authFailLimit)
  const authBlock = Number(input.authBlockSec)
  const ipRpm = Number(input.ipRpmLimit)
  const defaultOrgRpm = input.defaultOrgRpm.trim()
    ? Number(input.defaultOrgRpm.trim())
    : null
  const defaultOrgTpm = input.defaultOrgTpm.trim()
    ? Number(input.defaultOrgTpm.trim())
    : null
  if (
    defaultOrgRpm !== null &&
    (!Number.isInteger(defaultOrgRpm) ||
      defaultOrgRpm < 1 ||
      defaultOrgRpm > 10_000_000)
  ) {
    throw new Error('默认组织 RPM 必须为正整数或留空')
  }
  if (
    defaultOrgTpm !== null &&
    (!Number.isInteger(defaultOrgTpm) || defaultOrgTpm < 1)
  ) {
    throw new Error('默认组织 TPM 必须为正整数或留空')
  }
  if (!Number.isInteger(authFail) || authFail < 0 || authFail > 100_000) {
    throw new Error('L0 撞库阈值必须为 0–100,000 整数')
  }
  if (!Number.isInteger(authBlock) || authBlock < 10 || authBlock > 86_400) {
    throw new Error('L0 封禁时长必须为 10–86,400 秒整数')
  }
  if (!Number.isInteger(ipRpm) || ipRpm < 0 || ipRpm > 1_000_000) {
    throw new Error('L0 单 IP RPM 必须为 0–1,000,000 整数')
  }
  return {
    default_org_rpm: defaultOrgRpm,
    default_org_tpm: defaultOrgTpm,
    gateway_ip_auth_fail_limit: authFail,
    gateway_ip_auth_block_sec: authBlock,
    gateway_ip_rpm_limit: ipRpm,
  }
}
