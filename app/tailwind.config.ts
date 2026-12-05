import type { Config } from "tailwindcss";

const config: Config = {
  // `relative: true` resolves the globs from this file, not from the working directory.
  content: { relative: true, files: ["./src/**/*.{ts,tsx}"] },
  theme: {
    extend: {
      colors: {
        paper: "#f6f4ee",
        ink: "#1c1b18",
        line: "#dcd8cc",
        muted: "#6b675c",
        escrow: "#0f5c4a",
      },
      fontFamily: {
        sans: ["ui-sans-serif", "system-ui", "Segoe UI", "Helvetica Neue", "Arial", "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Cascadia Mono", "Consolas", "monospace"],
      },
    },
  },
  plugins: [],
};

export default config;
