import { auditLogsApi } from './audit-logs'
import { dashboardApi } from './dashboard'
import { invoicesApi } from './invoices'
import { mailJobsApi } from './mail-jobs'
import { orgsApi } from './orgs'
import { playgroundApi } from './playground'
import { settingsApi } from './settings'
import { usersApi } from './users'

export type * from './audit-logs'
export type * from './dashboard'
export type * from './invoices'
export type * from './mail-jobs'
export type * from './orgs'
export type * from './settings'
export type * from './users'

export {
  auditLogsApi,
  dashboardApi,
  invoicesApi,
  mailJobsApi,
  orgsApi,
  playgroundApi,
  settingsApi,
  usersApi,
}

export const opsApi = {
  ...dashboardApi,
  ...usersApi,
  ...orgsApi,
  ...invoicesApi,
  ...mailJobsApi,
  ...settingsApi,
  ...auditLogsApi,
  ...playgroundApi,
}
