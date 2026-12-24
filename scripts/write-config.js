/**
 * Writes resources/config.json, which the app reads when it starts. CI runs this before packaging.
 *
 * Everything in this file can be read by anyone who installs the app. Never add a
 * provider or payment key here: those belong in the Supabase function secrets.
 */

const fs   = require('fs');
const path = require('path');

const cfg = {
  LICENSE_HMAC_SECRET:             process.env.LICENSE_HMAC_SECRET             || '',
  UMAMI_WEBSITE_ID:                process.env.UMAMI_WEBSITE_ID                || '',
  DODO_PRO_CHECKOUT_URL:           process.env.DODO_PRO_CHECKOUT_URL           || 'https://checkout.dodopayments.com/buy/pdt_0NfSlPakjsXHejKSZgxND',
  DODO_STUDIO_CHECKOUT_URL:        process.env.DODO_STUDIO_CHECKOUT_URL        || 'https://checkout.dodopayments.com/buy/pdt_0NfSlpx2ktThlKQivLq6X',
  DODO_PRO_ANNUAL_CHECKOUT_URL:    process.env.DODO_PRO_ANNUAL_CHECKOUT_URL    || '',
  DODO_STUDIO_ANNUAL_CHECKOUT_URL: process.env.DODO_STUDIO_ANNUAL_CHECKOUT_URL || '',
  DODO_STARTER_CREDITS_URL:        process.env.DODO_STARTER_CREDITS_URL        || '',
  DODO_STANDARD_CREDITS_URL:       process.env.DODO_STANDARD_CREDITS_URL       || '',
  DODO_POWER_CREDITS_URL:          process.env.DODO_POWER_CREDITS_URL          || '',
  DODO_CUSTOMER_PORTAL_URL:        process.env.DODO_CUSTOMER_PORTAL_URL        || 'https://customer.dodopayments.com',
  SUPABASE_URL:                    process.env.SUPABASE_URL                    || '',
  SUPABASE_ANON_KEY:               process.env.SUPABASE_ANON_KEY               || '',
};

// LICENSE_HMAC_SECRET is security-critical — abort the build if it's absent
// so the saved license cannot be edited by hand.
if (!cfg.LICENSE_HMAC_SECRET && process.env.CI) {
  console.error('[write-config] FATAL: LICENSE_HMAC_SECRET is not set. Refusing to produce a packaged build without it.');
  process.exit(1);
}

const outPath = path.join(__dirname, '..', 'resources', 'config.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(cfg, null, 2), 'utf8');

console.log(`[write-config] wrote ${outPath}`);
Object.entries(cfg).forEach(([key, value]) => {
  if (!value) console.warn(`[write-config] WARNING: ${key} is empty — check GitHub secrets`);
});
console.log('[write-config] keys present:', Object.entries(cfg).filter(([, v]) => !!v).map(([k]) => k).join(', '));
