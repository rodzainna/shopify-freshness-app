import type { Config } from "@react-router/dev/config";

const appUrl = process.env.SHOPIFY_APP_URL;

export default {
  // Behind a TLS proxy the server sees http while the browser sends https
  allowedActionOrigins: appUrl ? [new URL(appUrl).host] : [],
} satisfies Config;
