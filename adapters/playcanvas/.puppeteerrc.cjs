// The render script drives chrome-headless-shell, which puppeteer downloads once per machine at the version this
// puppeteer release is tested with (so pinning puppeteer in package.json pins the browser too: [pc-pin]).
// The full Chrome is not needed.
module.exports = {
  chrome: { skipDownload: true },
  "chrome-headless-shell": { skipDownload: false },
};
