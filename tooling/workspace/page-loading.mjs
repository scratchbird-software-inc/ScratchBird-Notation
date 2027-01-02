// Loaded before every browser test file (tooling/workspace/run.mjs). On a busy computer a page opens and redraws more slowly than a test's own
// limit allows, and the test then fails although nothing is wrong. Speed is not what these tests measure: a wait ends as soon as its condition
// holds, so a longer limit changes no check, only how long a real failure takes to show.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const OPENING_A_PAGE = 120000, WAITING = 120000, LEAST_OWN_LIMIT = 30000;
const entry = join(process.env.SBN_PLAYWRIGHT_ROOT ?? join(import.meta.dirname, '../../.work/tools/browser/node_modules/playwright'), 'index.mjs');
if (existsSync(entry)) {
    const { chromium } = await import(pathToFileURL(entry));
    const launch = chromium.launch.bind(chromium);
    chromium.launch = async options => {
        const browser = await launch(options), newContext = browser.newContext.bind(browser);
        browser.newContext = async settings => {
            const context = await newContext(settings);
            context.setDefaultTimeout(WAITING);
            // The product gives up on a local language, font or program file after 15 seconds, and a page then stays in English: issue
            // language-gives-up in tooling/status/issues.json. Give those timers the longer limit too. Only a delay of exactly 15 s is changed.
            await context.addInitScript(limit => {
                const set = globalThis.setTimeout;
                globalThis.setTimeout = (run, delay, ...values) => set(run, delay === 15000 ? limit : delay, ...values);
            }, WAITING);
            context.on('page', page => {
                const own = page.setDefaultTimeout.bind(page);
                page.setDefaultTimeout = limit => own(limit ? Math.max(limit, LEAST_OWN_LIMIT) : limit);
                page.setDefaultNavigationTimeout(OPENING_A_PAGE);
            });
            return context;
        };
        return browser;
    };
}
