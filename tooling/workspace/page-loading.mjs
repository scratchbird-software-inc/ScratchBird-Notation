// Loaded before every browser test file (tooling/workspace/run.mjs). On a busy computer a page can take longer to open than the short limit a
// test sets for its checks. Opening a page is not what those tests measure, so it gets its own limit here. The limits of the checks stay as they are.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const OPENING_A_PAGE = 120000;
const entry = join(process.env.SBN_PLAYWRIGHT_ROOT ?? join(import.meta.dirname, '../../.work/tools/browser/node_modules/playwright'), 'index.mjs');
if (existsSync(entry)) {
    const { chromium } = await import(pathToFileURL(entry));
    const launch = chromium.launch.bind(chromium);
    chromium.launch = async options => {
        const browser = await launch(options), newContext = browser.newContext.bind(browser);
        browser.newContext = async settings => {
            const context = await newContext(settings);
            context.on('page', page => page.setDefaultNavigationTimeout(OPENING_A_PAGE));
            return context;
        };
        return browser;
    };
}
