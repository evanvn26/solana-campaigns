/** @type {import('next').NextConfig} */
const nextConfig = {
  // Solana libraries run only in route handlers; load them from node_modules instead of bundling them.
  serverExternalPackages: ["@coral-xyz/anchor", "@solana/web3.js", "@solana/spl-token"],
};

export default nextConfig;
