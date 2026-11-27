import type { NextConfig } from "next";
import path from "node:path";

const config: NextConfig = {
  transpilePackages: ["@marketsphere/shared-types", "@marketsphere/shared-validation"],
  poweredByHeader: false,
  // Docker image uses the standalone server (set only there: standalone tracing needs symlinks, which Windows dev may lack).
  ...(process.env.NEXT_STANDALONE ? { output: "standalone" as const, outputFileTracingRoot: path.resolve(process.cwd(), "../..") } : {}),
};
export default config;
