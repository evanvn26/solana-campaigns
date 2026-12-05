import type { Config } from "tailwindcss";

const config: Config = {
  // `relative: true` resolves the globs from this file, not from the working directory.
  content: { relative: true, files: ["./src/**/*.{ts,tsx}"] },
  theme: {
    extend: {
      colors: {
        // One neutral ramp. Surfaces stay grey so the money figures carry the page.
        page: "#fafafa",
        surface: "#ffffff",
        raised: "#f3f3f4",
        ink: "#171717",
        sub: "#4d4d4d",
        muted: "#6b6b6b",
        line: { DEFAULT: "rgba(23, 23, 23, 0.09)", strong: "rgba(23, 23, 23, 0.18)" },
        // The single accent: money that is held or has been paid.
        escrow: { DEFAULT: "#0f5c4a", dark: "#0a4537", soft: "#8dbaac", tint: "#e8f1ee" },
        // Semantic colours, toned to sit inside the ramp.
        warn: { DEFAULT: "#8a5300", tint: "#faf0db" },
        danger: { DEFAULT: "#b42318", tint: "#fbeae8" },
        unearned: "#dededf",
      },
      fontFamily: {
        sans: ["var(--font-sans)", "ui-sans-serif", "system-ui", "Segoe UI", "Helvetica Neue", "Arial", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "Cascadia Mono", "Consolas", "monospace"],
      },
      transitionTimingFunction: {
        out: "cubic-bezier(0.22, 1, 0.36, 1)",
      },
    },
  },
  plugins: [],
};

export default config;
