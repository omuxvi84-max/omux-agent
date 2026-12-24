// Prints PASS/FAIL lines and, on GitHub, shows them on the run page.
let failures = 0;
let warnings = 0;
const lines: string[] = [];
export const say = (line: string) => { lines.push(line); console.log(line); };
export const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (!ok) failures++;
  say(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
};
/** Something outside the code stopped a check from running. Never counted as a pass. */
export const warn = (what: string) => {
  warnings++;
  say(`WARN  ${what}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Not tested::${what}`);
};
export const group = async (name: string, run: () => Promise<void>) => {
  say(`\n# ${name}`);
  try { await run(); } catch (e) { check(`${name} completed`, false, e instanceof Error ? e.message : JSON.stringify(e)); }
};
export function finish(title: string): never {
  say(failures ? `\n${failures} check(s) failed` : warnings ? `\nNo failures, but ${warnings} check(s) could not run` : '\nAll checks passed');
  if (process.env.GITHUB_ACTIONS) console.log(`::notice title=${title}::${lines.join('\n').replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  process.exit(failures ? 1 : 0);
}
