import type { NextConfig } from "next";

// The Express API. Read at build time; in Docker it is the backend service's address.
const API_URL = process.env.API_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  output: "standalone",
  // Answers stream as server-sent events through the /api proxy; compression would buffer them.
  compress: false,
  async rewrites() {
    // Same-origin proxy: the browser only ever talks to this app, so the session cookie is
    // first-party and no CORS is needed.
    return [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
