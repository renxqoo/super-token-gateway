# Local browser-test TLS

These certificate and key files are public fixtures for isolated local browser tests. They contain no production secret and must never be used outside this test harness.

The certificate covers `localhost` and `127.0.0.1`. The harness uses `NODE_EXTRA_CA_CERTS` for the Next.js process and Playwright's test-only `ignoreHTTPSErrors` setting. Production HTTPS validation and the secure host Cookie remain active.
