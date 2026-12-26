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
const roles = (p: Page) => p.locator('.message').evaluateAll((all) => all.map((m) => (m.classList.contains('user') ? 'u' : 'a')).join(''));

const openSettings = async (item?: string) => {
  const hub = page.locator('.settings-hub');
  const sheet = page.locator('.settings-page');
  if (!(await sheet.count())) {
    await page.click('[aria-label="Settings"]');
    await sheet.waitFor({ timeout: 10_000 });
  } else if (item && !(await hub.count())) {
    await page.click('[aria-label="Back to settings"]');
    await hub.waitFor({ timeout: 10_000 });
  }
  if (item) {
    await page.locator('.settings-row').filter({ has: page.locator('strong', { hasText: item }) }).click();
    await hub.waitFor({ state: 'detached', timeout: 10_000 });
  }
};
const closeSettings = async () => {
  const close = page.locator('[aria-label="Close settings"]');
  if (await close.count()) await close.click();
  await page.locator('.settings-page').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
};

await group('Sign up', async () => {
  await page.goto(URL_);
  await page.click('text=Create an account');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password').fill(password);
  await page.locator('.check input').check();
  await page.getByRole('button', { name: 'Create account' }).click();
  const onboard = page.locator('.onboard');
  if (await onboard.waitFor({ timeout: 15_000 }).then(() => true, () => false)) {
    await page.getByRole('button', { name: 'Skip' }).click();
  }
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
  await page.click('button:has-text("Search")');
  await send('What is the population of Lilongwe? One sentence with a citation.');
  check('search shows sources', await page.locator('.sources').count(), (await page.locator('.assistant').last().innerText()).slice(0, 160));
  await page.click('button[aria-pressed=true]:has-text("Search")');
  await page.click('[aria-label="New chat"]');
  await send('Remember that my sister is called Tadala.');
  await page.getByRole('button', { name: 'Remember', exact: true }).click({ timeout: 10_000 });
  await page.waitForSelector('.approval', { state: 'detached', timeout: 10_000 });
  await openSettings('Memory');
  await page.locator('.settings-page >> text=Tadala').waitFor({ timeout: 10_000 });
  check('approved memory is saved', true);
  await closeSettings();
});
await group('Tasks, agents and settings', async () => {
  await openSettings('Tasks');
  await page.fill('[aria-label="Add a task"]', 'Buy sunscreen');
  await page.keyboard.press('Enter');
  await page.locator('[role=checkbox]').click();
  await page.waitForSelector('[role=checkbox][aria-checked=true]');
  check('tasks can be added and completed', true);
  await closeSettings();
  await openSettings('Agents');
  await page.locator('.settings-page').getByRole('button', { name: /^Writer/ }).click();
  await page.waitForSelector('[placeholder="Message Writer"]');
  check('switching agent starts a chat with it', true);
  await openSettings('Profile');
  await page.getByLabel('Display name').fill('Davie');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await page.waitForSelector('text=Profile saved.');
  await page.click('[aria-label="Back to settings"]');
  await page.locator('.settings-row').filter({ has: page.locator('strong', { hasText: 'Personality' }) }).click();
  await page.getByRole('radio', { name: /Short and direct/ }).click();
  await page.waitForTimeout(1500);
  await closeSettings();
  await page.reload();
  await page.waitForSelector('.composer', { timeout: 20_000 });
  await openSettings('Profile');
  const named = await page.getByLabel('Display name').inputValue();
  await page.click('[aria-label="Back to settings"]');
  await page.locator('.settings-row').filter({ has: page.locator('strong', { hasText: 'Personality' }) }).click();
  const focused = await page.getByRole('radio', { name: /Short and direct/ }).getAttribute('aria-checked');
  check('settings are kept', named === 'Davie' && focused === 'true', `${named} / ${focused}`);
  await closeSettings();
});
await group('Settings hub', async () => {
  const pages = ['Profile', 'Voice', 'Models', 'Personality', 'Appearance', 'Agents', 'Memory', 'Tasks', 'Files', 'Integrations', 'Support & Services', 'About', 'Privacy'];
  const seen: string[] = [];
  await openSettings();
  for (const name of pages) {
    await page.locator('.settings-row').filter({ has: page.locator('strong', { hasText: name }) }).click();
    const title = await page.locator('.settings-page h1').innerText();
    seen.push(title);
    await page.click('[aria-label="Back to settings"]');
    await page.waitForSelector('.settings-hub');
  }
  check('every settings page opens and returns to the hub', seen.length === pages.length && seen.every((t, i) => t.includes(pages[i].split(' ')[0])), seen.join(', '));
  await closeSettings();
});
await group('Live voice', async () => {
  await page.click('[aria-label="New chat"]');
  await page.click('[aria-label="Talk to Muxi"]');
  await page.waitForSelector('.orb.listening', { timeout: 20_000 });
  check('voice connects and listens', true);
  if (process.env.SPEECH_WAV) {
    const heard = await page.waitForFunction(() => /lilongwe/i.test(document.querySelector('.captions .muxi')?.textContent ?? ''), null, { timeout: 40_000 }).then(() => true, () => false);
    check('Muxi answers a spoken question', heard, `${await page.locator('.voice .state').innerText()} | ${await page.locator('.captions').innerText()}`.replace(/\s+/g, ' '));
    await page.waitForSelector('.orb.listening', { timeout: 30_000 });
  }
  await page.screenshot({ path: 'ui-voice.png' });
  await page.click('[aria-label="End voice chat"]');
  if (process.env.SPEECH_WAV) {
    await page.waitForFunction(() => document.querySelectorAll('.message').length >= 2, null, { timeout: 15_000 });
    check('the spoken exchange is saved to the chat in order', (await roles(page)).startsWith('ua'), (await page.locator('.thread').innerText()).replace(/\s+/g, ' ').slice(0, 200));
  }
});
await group('Leaving', async () => {
  await openSettings();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForSelector('.composer', { timeout: 20_000 });
  check('sign out and back in', true);
});
// Always attempted, so a failed run leaves nothing behind.
await group('Account deletion', async () => {
  await page.reload();
  await page.waitForSelector('.composer', { timeout: 20_000 });
  await openSettings('Privacy');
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
