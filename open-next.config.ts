import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import kvIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/kv-incremental-cache";

// ISR pages (/v/[slug], sitemap) keep their rendered copies in Workers KV.
export default defineCloudflareConfig({
  incrementalCache: kvIncrementalCache,
});
