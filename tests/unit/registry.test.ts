import { describe, expect, it } from 'vitest';
import { catalog, disabledSet, TOOL_META, UNAVAILABLE, validateArgs } from '../../supabase/functions/muxi/registry';

describe('tool registry', () => {
  it('covers every callable Muxi tool and refuses device runtimes', () => {
    const names = new Set(TOOL_META.map((t) => t.name));
    for (const name of ['web_search', 'list_tools', 'list_agents', 'generate_image', 'google_gmail', 'create_job']) {
      expect(names.has(name)).toBe(true);
    }
    expect(UNAVAILABLE.map((u) => u.id)).toEqual(expect.arrayContaining(['os_shell', 'android_adb', 'browser_automation']));
  });

  it('validates required arguments and enums', () => {
    const schema = { type: 'object', properties: { query: { type: 'string' }, n: { type: 'integer' }, flag: { type: 'boolean' }, kind: { type: 'string', enum: ['a', 'b'] } }, required: ['query'] };
    expect(validateArgs(schema, { query: 'kwacha' })).toBeNull();
    expect(validateArgs(schema, {})).toBe('Missing query');
    expect(validateArgs(schema, { query: 1 })).toBe('query must be text');
    expect(validateArgs(schema, { query: 'x', n: 'no' })).toBe('n must be a whole number');
    expect(validateArgs(schema, { query: 'x', flag: 'yes' })).toBe('flag must be true or false');
    expect(validateArgs(schema, { query: 'x', kind: 'z' })).toBe('Invalid kind');
  });

  it('marks disabled and unconfigured tools without dropping them from the catalog', () => {
    const body = catalog({ google: false, draw: true, search: true, youtube: false, disabled: ['web_search'] });
    const search = body.available.find((t) => t.name === 'web_search');
    const tube = body.available.find((t) => t.name === 'youtube_search');
    const mail = body.available.find((t) => t.name === 'google_gmail');
    expect(search?.status).toBe('off');
    expect(tube?.status).toBe('needs_setup');
    expect(mail?.status).toBe('needs_setup');
    expect(disabledSet({ disabledTools: ['web_search', 1, ''] }).has('web_search')).toBe(true);
  });
});
