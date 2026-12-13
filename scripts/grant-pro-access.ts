#!/usr/bin/env node
import { runProfileCommand } from './lib/profile';

runProfileCommand('grant-pro-access', `
Admin Script: Grant Pro Access to Users

Usage:
  npx tsx scripts/grant-pro-access.ts <email> [options]

Options:
  --expires <date>    Set expiration date (YYYY-MM-DD), default: 2099-12-31
  --credits <number>  Add bonus top-up credits (Pro only feature)
  --dry-run           Show what would happen without making changes
  --help              Show this help message

Examples:
  # Grant lifetime Pro access
  npx tsx scripts/grant-pro-access.ts user@example.com

  # Grant Pro access until specific date
  npx tsx scripts/grant-pro-access.ts user@example.com --expires 2025-12-31

  # Grant Pro + 50 bonus credits
  npx tsx scripts/grant-pro-access.ts user@example.com --credits 50

  # Check what would happen (dry run)
  npx tsx scripts/grant-pro-access.ts user@example.com --dry-run
  `);
