import { FlatCompat } from "@eslint/eslintrc";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const eslintConfig = [
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      "out/**",
      "build/**",
      ".open-next/**",
      ".wrangler/**",
      ".worktrees/**",
      "next-env.d.ts",
    ],
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
    },
  },
];

// Each rule here stops a mistake that was made at least twice. CLAUDE.md lists them under "Rules and what enforces them".
const sharedWrite = (object) => `CallExpression[callee.property.name=/^(insert|update|upsert|delete)$/]${object}`;
const sharedVideoWrites = [
  sharedWrite("[callee.object.callee.property.name='from'][callee.object.arguments.0.value='video_analyses']"),
  "CallExpression[callee.property.name='rpc'][arguments.0.value=/video_analysis/]",
].map(selector => ({
  selector,
  message: "Everyone reads video_analyses, so only lib/video-save-utils.ts and lib/shared-analysis.ts write it. Call saveVideoAnalysisWithRetry, shareSummary or shareQuestions, or add a function there that takes a ServerMade value.",
}));
const skipsBackup = "This skips the backup provider, so the feature fails in Hong Kong. Call generateAIResponse from lib/ai-client.ts.";
const oneProvider = [
  { group: ["**/ai-providers/chat-completions", "**/ai-providers/gemini-adapter"], message: skipsBackup },
  { group: ["**/ai-client", "**/ai-providers"], importNames: ["askOneProvider", "generateWithProvider"], message: skipsBackup },
];
const stockQuestions = {
  group: ["**/suggested-question-fallback"],
  message: "Stock questions are for the screen only. On the server they get saved as the video's own. Return the real questions, or apiError(502, …).",
};
const restrictImports = (...patterns) => ({ "no-restricted-imports": ["error", { patterns }] });

eslintConfig.push(
  {
    files: ["app/**", "components/**", "contexts/**", "lib/**"],
    ignores: ["**/__tests__/**", "lib/video-save-utils.ts", "lib/shared-analysis.ts"],
    rules: { "no-restricted-syntax": ["error", ...sharedVideoWrites] },
  },
  { files: ["app/**", "components/**"], rules: restrictImports(...oneProvider) },
  {
    files: ["app/api/**", "lib/**"],
    ignores: ["**/__tests__/**", "lib/ai-providers/**", "lib/ai-client.ts", "lib/ai-processing.ts"],
    rules: restrictImports(...oneProvider, stockQuestions),
  },
);

export default eslintConfig;
