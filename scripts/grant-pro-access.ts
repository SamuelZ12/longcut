#!/usr/bin/env node
import { runProfileCommand } from './lib/profile';

runProfileCommand('grant-pro-access', `
Admin Script: Grant Pro Access to Users

Usage:
  npx tsx scripts/grant-pro-access.ts <email> [options]

Options:
  --expires <date>    Set usage period end (YYYY-MM-DD); revoke access manually
  --credits <number>  Add bonus top-up credits (Pro only feature)
  --dry-run           Show what would happen without making changes
  --help              Show this help message

Examples:
  # Grant lifetime Pro access
  npx tsx scripts/grant-pro-access.ts user@example.com

  # Set a manual grant period end (does not revoke access)
  npx tsx scripts/grant-pro-access.ts user@example.com --expires 2030-12-31

  # Grant Pro + 50 bonus credits
  npx tsx scripts/grant-pro-access.ts user@example.com --credits 50

  # Check what would happen (dry run)
  npx tsx scripts/grant-pro-access.ts user@example.com --dry-run
  `);
