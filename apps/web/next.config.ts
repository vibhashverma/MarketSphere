import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@marketsphere/shared-types", "@marketsphere/shared-validation"],
  poweredByHeader: false,
};
export default config;
