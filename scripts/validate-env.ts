#!/usr/bin/env tsx
import { loadLocalEnv } from './lib/env';
import { getEffectiveProviderKey, normalizeProviderKey, providers } from '../lib/ai-providers/provider-config';
import { dashboardClient, stripeDashboard } from './lib/stripe';

loadLocalEnv(false);
const env = process.env;
const stripePrefixes = {
  STRIPE_SECRET_KEY: 'sk_',
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_',
  STRIPE_WEBHOOK_SECRET: 'whsec_',
  STRIPE_PRO_PRICE_ID: 'price_',
  STRIPE_PRO_ANNUAL_PRICE_ID: 'price_',
  STRIPE_TOPUP_PRICE_ID: 'price_',
};

function validate() {
  const required = [
    'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY',
    ...Object.keys(stripePrefixes),
  ];
  const errors = required.filter(key => !env[key]?.trim()).map(key => `Missing required environment variable: ${key}`);
  const recommended = {
    NEXT_PUBLIC_APP_URL: env.NEXT_PUBLIC_APP_URL,
    AI_PROVIDER: env.AI_PROVIDER ?? env.NEXT_PUBLIC_AI_PROVIDER,
    AI_DEFAULT_MODEL: env.AI_DEFAULT_MODEL,
  };
  const warnings = Object.entries(recommended)
    .filter(([, value]) => !value?.trim())
    .map(([key]) => `Missing recommended environment variable: ${key}`);

  if (recommended.AI_PROVIDER?.trim() && !normalizeProviderKey(recommended.AI_PROVIDER)) errors.push('Unknown AI_PROVIDER');
  if (env.STRIPE_SECRET_KEY?.startsWith('sk_live_') && !env.NEXT_PUBLIC_APP_URL?.startsWith('https://')) {
    errors.push('Live Stripe requires an HTTPS NEXT_PUBLIC_APP_URL');
  }
  if (env.STRIPE_PRO_PRICE_ID && env.STRIPE_PRO_PRICE_ID === env.STRIPE_PRO_ANNUAL_PRICE_ID) {
    errors.push('Monthly and annual prices must differ');
  }
  const provider = getEffectiveProviderKey();
  if (!Object.values(providers).some(({ env: key }) => env[key]?.trim())) {
    errors.push('Missing AI provider key: set MINIMAX_API_KEY for MiniMax, XAI_API_KEY for Grok, GEMINI_API_KEY for Gemini, or OPENAI_API_KEY for OpenAI.');
  }
  const key = providers[provider].env;
  if (recommended.AI_PROVIDER?.trim() && !env[key]?.trim()) errors.push(`AI_PROVIDER is set to "${provider}" but ${key} is missing.`);

  for (const [key, prefix] of Object.entries(stripePrefixes)) {
    if (env[key] && !env[key].startsWith(prefix)) errors.push(`${key} must start with "${prefix}"`);
  }
  if (env.STRIPE_SECRET_KEY?.includes('_test_') !== env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.includes('_test_')) {
    warnings.push('Stripe key mismatch: Secret key and publishable key are from different modes (test/live)');
  }
  return { errors, warnings };
}

async function main() {
  console.log('🔍 Validating environment configuration...\n');
  const { errors, warnings } = validate();
  if (errors.length) {
    console.log('\n❌ Validation Failed:\n');
    errors.forEach(error => console.log(`  • ${error}`));
  } else {
    console.log('\n✅ All required environment variables are configured correctly');
  }
  if (warnings.length) {
    console.log('\n⚠️  Warnings:\n');
    warnings.forEach(warning => console.log(`  • ${warning}`));
  }
  if (errors.length) {
    console.log('\n💡 Tip: Copy .env.example to .env.local and fill in the required values');
    console.log('   See docs/STRIPE_PRICE_SETUP.md for Stripe configuration instructions\n');
    process.exit(1);
  }

  console.log('\n🔍 Validating Stripe Customer Portal...');
  try {
    const stripe = dashboardClient(env.STRIPE_SECRET_KEY!);
    const configs = await stripe.billingPortal.configurations.list({ limit: 1, is_default: true, active: true });
    console.log(configs.data.length
      ? '✅ Stripe Customer Portal is configured'
      : '⚠️  Stripe Customer Portal is not configured. Run: npm run stripe:setup-portal');
  } catch {
    console.log('⚠️  Could not verify Stripe Customer Portal configuration');
  }
  console.log('\n📊 Environment Summary:');
  console.log(`  • Node Environment: ${env.NODE_ENV || 'development'}`);
  console.log(`  • Stripe Mode: ${stripeDashboard().mode}`);
  console.log(`  • Supabase Project: ${env.NEXT_PUBLIC_SUPABASE_URL?.match(/https:\/\/([^.]+)/)?.[1] || 'unknown'}`);
  console.log('\n✨ Environment validation passed!\n');
  process.exit(0);
}

main().catch(error => {
  console.error('Unexpected error during validation:', error);
  process.exit(1);
});
