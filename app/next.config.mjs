/** @type {import('next').NextConfig} */
const nextConfig = {
  // A second dev server (for example a preview on another port) can keep its own build
  // directory by setting NEXT_DIST_DIR, so the two do not overwrite each other's output.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Solana libraries run only in route handlers; load them from node_modules instead of bundling them.
  serverExternalPackages: ["@coral-xyz/anchor", "@solana/web3.js", "@solana/spl-token"],
};

export default nextConfig;
