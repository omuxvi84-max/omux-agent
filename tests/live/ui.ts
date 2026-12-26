// Drives the built app in Chrome at phone size against the real backend.
// Needs `vite preview` on port 4173. Uses a throwaway account and deletes it.
import { chromium, type Page } from 'playwright-core';
import { check, finish, group } from './report';

const URL_ = process.env.APP_URL ?? 'http://localhost:4173';
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    ...(process.env.SPEECH_WAV ? [`--use-file-for-fake-audio-capture=${process.env.SPEECH_WAV}%noloop`] : [])],
});
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, permissions: ['microphone'] };
const context = await browser.newContext(phone);
const page = await context.newPage();
const problems: string[] = [];
page.on('pageerror', (e) => problems.push(e.message));
page.on('dialog', (d) => void d.accept());
const email = `muxi-ci-ui-${Date.now()}@omuxvi.com`;
const password = crypto.randomUUID();

const idle = (p: Page) => p.waitForFunction(() => !document.querySelector('[aria-label="Stop"]') && !document.querySelector('[aria-busy=true]'), null, { timeout: 90_000 });
const send = async (text: string) => {
  await page.fill('.composer textarea', text);
  await page.click('[aria-label="Send"]');
  await page.waitForSelector('[aria-label="Stop"]', { timeout: 10_000 });
  await idle(page);
  return page.locator('.assistant').last().innerText();
};
const menu = async (item: string) => { await page.click('[aria-label="Open menu"]'); await page.waitForSelector('.drawer.open'); await page.locator('.drawer').getByRole('button', { name: item, exact: true }).click(); };
const closeSheet = () => page.getByRole('button', { name: 'Close settings' }).click();
const openAccount = async () => {
  await page.click('[aria-label="Open menu"]');
  await page.waitForSelector('.drawer.open');
  await page.locator('.drawer').getByRole('button', { name: 'Account', exact: true }).click();
  await page.waitForSelector('.settings-hub');
};
const settingsPage = async (item: string) => {
  await openAccount();
  const rows = page.locator('button.settings-row');
  const index = await rows.evaluateAll((els, wanted) => els.findIndex((el) => el.querySelector('strong')?.textContent?.trim() === wanted), item);
  if (index < 0) throw new Error(`Account item not found: ${item}`);
  await rows.nth(index).click();
};
const roles = (p: Page) => p.locator('.message').evaluateAll((all) => all.map((m) => (m.classList.contains('user') ? 'u' : 'a')).join(''));

await group('Sign up', async () => {
  await page.goto(URL_);
  await page.click('text=Create an account');
  await page.fill('input[type=email]', email);
  await page.fill('input[autocomplete=new-password]', password);
  await page.locator('input[autocomplete=new-password]').nth(1).fill(password);
  await page.locator('input[type=checkbox]').check();
  await page.click('text=Create account');
  const skip = page.getByText('Skip', { exact: true });
  await skip.waitFor({ state: 'visible', timeout: 10_000 }).then(() => skip.click()).catch(() => {});
  await page.waitForSelector('text=How can I help you today?', { timeout: 20_000 });
  check('new account opens the home screen', true);
});
await group('Chat', async () => {
  const first = await send('My bus leaves at 6:45. Just acknowledge.');
  check('a reply appears', first.length > 2, first.slice(0, 80));
  const second = await send('When does my bus leave? Time only.');
  check('Muxi remembers earlier turns', second.includes('6:45'), second.trim());
  check('messages are in order', (await roles(page)) === 'uaua', await roles(page));
  await page.reload();
  await page.waitForSelector('text=How can I help you today?');
  await page.click('[aria-label="Open menu"]');
  await page.locator('.chats .main').first().click();
  await page.waitForFunction(() => document.querySelectorAll('.message').length === 4, null, { timeout: 15_000 });
  check('history survives a restart in order', (await roles(page)) === 'uaua' && (await page.locator('.message').first().innerText()).includes('6:45'));
});
await group('Stop before the first word', async () => {
  let sent = 0;
  await page.route('**/functions/v1/muxi/chat', () => { sent++; }); // never answers
  await page.fill('.composer textarea', 'Never mind');
  await page.click('[aria-label="Send"]');
  await page.click('[aria-label="Stop"]');
  await page.waitForTimeout(1500);
  check('the text comes back and is not sent again', sent === 1 && await page.inputValue('.composer textarea') === 'Never mind', `${sent} sent`);
  await page.fill('.composer textarea', '');
  await page.unroute('**/functions/v1/muxi/chat');
});
await group('Two devices', async () => {
  const other = await (await browser.newContext({ ...phone, storageState: await context.storageState() })).newPage();
  await other.goto(URL_);
  await other.click('[aria-label="Open menu"]');
  await other.locator('.chats .main').first().click();
  await other.waitForFunction(() => document.querySelectorAll('.message').length === 4);
  await other.waitForTimeout(2500);
  await send('Say hello to my other phone.');
  await other.waitForFunction(() => document.querySelectorAll('.message').length === 6 && !document.querySelector('[aria-busy=true]'), null, { timeout: 15_000 });
  check('a second device updates by itself, in order', (await roles(other)) === 'uauaua');
  await other.context().close();
});
await group('Stop and retry', async () => {
  await page.fill('.composer textarea', 'Write a 1500 word essay about Lake Malawi.');
  await page.click('[aria-label="Send"]');
  await page.waitForFunction(() => (document.querySelector('.message:last-of-type .working') === null) && [...document.querySelectorAll('.assistant')].at(-1)!.textContent!.length > 60, null, { timeout: 60_000 });
  await page.click('[aria-label="Stop"]');
  await page.waitForSelector('text=You stopped this answer.', { timeout: 10_000 });
  check('stop keeps the partial answer', true);
  const before = await page.locator('.message').count();
  await page.waitForTimeout(1500);
  await page.locator('[aria-label="Try again"]').click();
  await page.waitForSelector('[aria-label="Stop"]');
  await page.waitForTimeout(3000);
  await page.locator('[aria-label="Stop"]').click({ timeout: 3000 }).catch(() => {});
  await idle(page);
  check('retry replaces the answer', (await page.locator('.message').count()) === before);
});
await group('Files, search and memory', async () => {
  await page.click('[aria-label="New chat"]');
  await page.setInputFiles('input[type=file]', { name: 'room.txt', mimeType: '', buffer: Buffer.from('The wifi password is mvuu-2031.') });
  await page.waitForSelector('[aria-label="Remove room.txt"]', { timeout: 20_000 });
  const read = await send('What is the wifi password in this file? Password only.');
  check('an attached file is read', read.includes('mvuu-2031'), read.trim());
  await page.click('[aria-label="New chat"]');
  await page.click('[aria-label="Search the web"]');
  await send('What is the population of Lilongwe? One sentence with a citation.');
  check('search shows sources', await page.locator('.sources').count(), (await page.locator('.assistant').last().innerText()).slice(0, 160));
  await page.click('[aria-label="Search the web"][aria-pressed=true]');
  await page.click('[aria-label="New chat"]');
  await send('Remember that my sister is called Tadala.');
  await page.getByRole('button', { name: 'Remember', exact: true }).click({ timeout: 10_000 });
  await page.waitForSelector('.approval', { state: 'detached', timeout: 10_000 });
  await settingsPage('Memory');
  await page.locator('dialog >> text=Tadala').waitFor({ timeout: 10_000 });
  check('approved memory is saved', true);
  await closeSheet();
});
await group('Tasks and settings', async () => {
  await settingsPage('Tasks');
  await page.fill('[aria-label="Add a task"]', 'Buy sunscreen');
  await page.keyboard.press('Enter');
  await page.locator('[role=checkbox]').click();
  await page.waitForSelector('[role=checkbox][aria-checked=true]');
  check('tasks can be added and completed', true);
  await closeSheet();
  await page.click('[aria-label="Choose model"]');
  await page.waitForSelector('[aria-label="AI models"]');
  await page.getByRole('option', { name: /Auto/ }).click();
  check('models open from the chat bar', true);
  await settingsPage('Profile');
  await page.getByLabel('Display name').fill('Davie');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await page.waitForSelector('text=Profile saved.');
  await page.click('[aria-label="Back to settings"]');
  await page.locator('.settings-row').filter({ has: page.locator('strong', { hasText: 'Personality' }) }).click();
  await page.getByRole('radio', { name: /Short and direct/ }).click();
  await page.waitForTimeout(1500);
  await closeSheet();
  await page.reload();
  await page.waitForSelector('.composer', { timeout: 20_000 });
  await settingsPage('Profile');
  const named = await page.getByLabel('Display name').inputValue();
  await page.click('[aria-label="Back to settings"]');
  await page.locator('.settings-row').filter({ has: page.locator('strong', { hasText: 'Personality' }) }).click();
  const focused = await page.getByRole('radio', { name: /Short and direct/ }).getAttribute('aria-checked');
  check('settings are kept', named === 'Davie' && focused === 'true', `${named} / ${focused}`);
  await closeSheet();
});
await group('Account hub', async () => {
  const pages = ['Profile', 'Voice', 'Personality', 'Appearance', 'Memory', 'Tasks', 'Files', 'Integrations', 'Support & Services', 'About', 'Privacy'];
  const seen: string[] = [];
  await openAccount();
  for (const name of pages) {
    await page.locator('.settings-row').filter({ has: page.locator('strong', { hasText: name }) }).click();
    const title = await page.locator('.settings-page h1').innerText();
    seen.push(title);
    await page.click('[aria-label="Back to settings"]');
    await page.waitForSelector('.settings-hub');
  }
  check('every account page opens and returns to the hub', seen.length === pages.length && seen.every((t, i) => t.includes(pages[i].split(' ')[0])), seen.join(', '));
  await closeSheet();
});
await group('Live voice', async () => {
  await page.click('[aria-label="New chat"]');
  await page.click('[aria-label="Talk to Muxi"]');
  await page.waitForSelector('.live-avatar.listening, .orb.listening', { timeout: 20_000 });
  check('voice connects and listens', true);
  if (process.env.SPEECH_WAV) {
    const heard = await page.waitForFunction(() => /lilongwe/i.test(document.querySelector('.captions .muxi')?.textContent ?? ''), null, { timeout: 40_000 }).then(() => true, () => false);
    check('Muxi answers a spoken question', heard, `${await page.locator('.voice .state').innerText()} | ${await page.locator('.captions').innerText()}`.replace(/\s+/g, ' '));
    await page.waitForSelector('.live-avatar.listening, .orb.listening', { timeout: 30_000 });
  }
  await page.screenshot({ path: 'ui-voice.png' });
  await page.click('[aria-label="End voice chat"]');
  if (process.env.SPEECH_WAV) {
    await page.waitForFunction(() => document.querySelectorAll('.message').length >= 2, null, { timeout: 15_000 });
    check('the spoken exchange is saved to the chat in order', (await roles(page)).startsWith('ua'), (await page.locator('.thread').innerText()).replace(/\s+/g, ' ').slice(0, 200));
  }
});
await group('Leaving', async () => {
  await page.click('[aria-label="Open menu"]');
  await page.waitForSelector('.drawer.open');
  await page.locator('.drawer').getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.fill('input[type=email]', email);
  await page.fill('input[type=password]', password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForSelector('.composer', { timeout: 20_000 });
  check('sign out and back in', true);
});
// Always attempted, so a failed run leaves nothing behind.
await group('Account deletion', async () => {
  await page.reload();
  await page.waitForSelector('.composer', { timeout: 20_000 });
  await settingsPage('Privacy');
  await page.click('text=Delete account');
  await page.getByLabel('Type DELETE to confirm').fill('DELETE');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.locator('.danger-zone').getByRole('button', { name: 'Delete account' }).click();
  await page.waitForSelector('text=Welcome back', { timeout: 30_000 });
  check('account can be deleted in the app', true);
});
check('no script errors', !problems.length, problems.slice(0, 3));
await page.screenshot({ path: 'ui-last.png' });
await browser.close();
finish('Live app report');
