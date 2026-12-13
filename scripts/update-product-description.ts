#!/usr/bin/env tsx
import type Stripe from 'stripe';
import { initializeStripe, loadStripeEnv, stripeDashboard } from './lib/stripe';

loadStripeEnv();

async function findLongCutProProduct(stripe: Stripe): Promise<Stripe.Product | null> {
  const id = process.env.STRIPE_PRO_PRICE_ID;
  if (!id) throw new Error('Set STRIPE_PRO_PRICE_ID');
  const { product, active, recurring } = await stripe.prices.retrieve(id, { expand: ['product'] });
  if (!active || recurring?.interval !== 'month' || recurring.interval_count !== 1 || recurring.usage_type === 'metered') {
    throw new Error('STRIPE_PRO_PRICE_ID must be an active monthly licensed price');
  }
  return typeof product === 'object' && !product.deleted && product.active ? product : null;
}

async function updateProductDescription(stripe: Stripe, productId: string, oldDescription: string) {
  const matches = oldDescription.match(/\b\d+\s+videos?\s+per\s+month\b/gi);
  if (matches?.length === 1 && /^100\s/.test(matches[0])) return;
  if (matches?.length !== 1 || !/^40\s/.test(matches[0])) throw new Error('Unexpected product description; review manually');

  const newDescription = oldDescription.replace(matches[0], '100 videos per month');
  console.log('📝 Updating product description...');
  console.log(`   Old: ${oldDescription}`);
  console.log(`   New: ${newDescription}\n`);

  try {
    await stripe.products.update(productId, { description: newDescription });
    console.log('✅ Product description updated successfully!\n');
  } catch (error) {
    if (error instanceof Error) {
      console.error('❌ Error updating product:', error.message);
    } else {
      console.error('❌ Unexpected error:', error);
    }
    process.exit(1);
  }
}

async function main() {
  console.log('🚀 Update Stripe Product Description\n');
  console.log('This script will update the LongCut Pro product description.\n');

  const stripe = initializeStripe();

  const { mode, url } = stripeDashboard();
  console.log(`ℹ️  Mode: ${mode}\n`);

  console.log('🔍 Searching for LongCut Pro product...\n');
  const product = await findLongCutProProduct(stripe);

  if (!product) {
    console.error('❌ Error: Could not find LongCut Pro product');
    console.error('   Please check your Stripe dashboard to verify the product exists\n');
    process.exit(1);
  }

  console.log('✅ Found product:');
  console.log(`   ID: ${product.id}`);
  console.log(`   Name: ${product.name}`);
  console.log(`   Description: ${product.description || '(none)'}\n`);

  if (!product.description) {
    console.error('❌ Error: Product has no description to update\n');
    process.exit(1);
  }

  await updateProductDescription(stripe, product.id, product.description);

  console.log('🎉 Update complete!\n');
  console.log('📚 Next steps:');
  console.log('   1. Verify the change in your Stripe Dashboard');

  console.log(`      ${url}/products/${product.id}`);
  console.log('   2. Test the subscription update flow to see the new description\n');
  console.log('✨ Done!\n');
}

main().catch((error) => {
  console.error('💥 Unexpected error during update:', error);
  process.exit(1);
});
