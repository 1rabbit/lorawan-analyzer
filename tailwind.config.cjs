// The classes used in public/ decide what public/tailwind.css holds: after adding a
// Tailwind class to a page or a script, run `npm run build:css` and commit the result.
module.exports = {
  content: ["./public/*.html", "./public/*.js"],
  theme: { extend: {} },
  plugins: [],
};
