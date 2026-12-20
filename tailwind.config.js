/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./index.html", "./app.js"],
  theme: {
    extend: {
      colors: {
        ink: "#172033",
        muted: "#667085",
        brand: "#2563EB",
        success: "#15803D",
        warning: "#A16207",
        danger: "#DC2626",
      },
      borderRadius: {
        card: "14px",
      },
      boxShadow: {
        card: "0 1px 2px rgba(16,24,40,.04), 0 8px 24px rgba(16,24,40,.04)",
      },
    },
  },
  plugins: [],
};
