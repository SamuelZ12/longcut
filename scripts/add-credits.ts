#!/usr/bin/env node
import { runProfileCommand } from './lib/profile';

runProfileCommand('add-credits', `
Admin Script: Add Credits to Users

Adds topup credits without modifying subscription status.

Usage:
  npx tsx scripts/add-credits.ts <email> <credits> [options]

Arguments:
  <email>             User's email address
  <credits>           Number of credits to add (must be positive)

Options:
  --dry-run           Show what would happen without making changes
  --help              Show this help message

Examples:
  # Add 10 credits to a user
  npx tsx scripts/add-credits.ts user@example.com 10

  # Preview adding 50 credits (dry run)
  npx tsx scripts/add-credits.ts user@example.com 50 --dry-run
  `);
