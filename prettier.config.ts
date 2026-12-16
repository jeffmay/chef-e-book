import { type Config } from "prettier";

const config = {
  semi: true,
  singleQuote: false,
  tabWidth: 2,
  trailingComma: "all",
  printWidth: 100,
  arrowParens: "always",
  overrides: [
    {
      files: ["*.json"],
      excludeFiles: ["graphify-out/**"],
    },
  ],
} as const satisfies Config;

export default config;
