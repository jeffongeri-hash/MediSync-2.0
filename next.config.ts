import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // pg, Prisma, and PDF.js run server-side only. Notes are PDFs up to the 8 MB intake limit.
  serverExternalPackages: ["pg", "@prisma/adapter-neon", "@neondatabase/serverless", "pdfjs-dist"],
  experimental: { serverActions: { bodySizeLimit: "10mb" } },
  poweredByHeader: false,
};

export default nextConfig;
