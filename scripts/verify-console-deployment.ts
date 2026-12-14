import { verifyConsoleDeployment } from "@gateway/console-api";

export { verifyConsoleDeployment };

if (import.meta.main) {
  const publicUrl = process.env.CONSOLE_ACCEPTANCE_PUBLIC_URL;
  const adminUrl = process.env.CONSOLE_ACCEPTANCE_ADMIN_URL;
  const adminAccessToken = process.env.CONSOLE_ACCEPTANCE_ADMIN_TOKEN;
  if (!publicUrl || !adminUrl || !adminAccessToken) {
    throw new Error(
      "Set CONSOLE_ACCEPTANCE_PUBLIC_URL, CONSOLE_ACCEPTANCE_ADMIN_URL and CONSOLE_ACCEPTANCE_ADMIN_TOKEN",
    );
  }
  console.log(
    JSON.stringify(
      await verifyConsoleDeployment({
        publicUrl,
        adminUrl,
        adminAccessToken,
        allowPublicLoopbackHttp: process.env.CONSOLE_ACCEPTANCE_ALLOW_PUBLIC_LOOPBACK_HTTP === "1",
      }),
    ),
  );
}
