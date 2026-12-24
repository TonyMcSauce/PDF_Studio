// Runs the static site on a local server and drives it in Chromium.
// Set CHROME_PATH to use an installed Chrome instead of Playwright's download.
// Set PORT to run several copies of the project side by side.
const { defineConfig } = require('@playwright/test');
const PORT = process.env.PORT || 4173;

module.exports = defineConfig({
  testDir: '.',
  testMatch: '*.spec.js',
  timeout: 60000,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: `http://localhost:${PORT}`,
    acceptDownloads: true,
    serviceWorkers: 'block',
    launchOptions: process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] } : {},
  },
  webServer: {
    command: `python3 -m http.server ${PORT} -d ..`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
  },
});
