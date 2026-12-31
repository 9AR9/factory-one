// Next.js downloads Google fonts while it builds, and a check has no network.
// Next.js reads this file instead, and gets a stand-in for any font it asks for.
const css = `@font-face {
  font-family: 'Stand-in';
  font-style: normal;
  font-weight: 100 900;
  src: url(https://fonts.gstatic.com/stand-in.woff2) format('woff2');
}`;

module.exports = new Proxy({}, { get: () => css });
