import * as database from '../../src/lib/account-database';

declare global {
  interface Window {
    accountDatabaseProbe: typeof database;
  }
}

window.accountDatabaseProbe = database;
