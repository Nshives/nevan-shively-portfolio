import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  images: { formats: ["image/avif", "image/webp"] },
  // Renamed pages keep their old links working.
  async redirects() {
    return [{ source: "/work/comp-battiger", destination: "/work/comp-frankenstein", permanent: true }];
  },
};

export default nextConfig;
