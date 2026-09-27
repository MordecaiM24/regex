import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { compile } from '../src/regex';
import { Sim } from '../src/sim';

const fx = { explode() {}, splash() {} };
const machine = (pattern: string) => new Sim(compile(pattern), fx, () => 1);

/** Would egrep print this line? */
function selects(pattern: string, line: string) {
  const s = machine(pattern);
  s.replay(line);
  return s.accepted;
}

/** The pieces of the line egrep would colour in. */
function coloured(pattern: string, line: string) {
  return machine(pattern).spans(line).map(([a, b]) => line.slice(a, b));
}

test('a pattern matches anywhere in the line unless anchored', () => {
  expect(selects('cat', 'a cat!')).toBe(true);
  expect(selects('cat', 'a cot!')).toBe(false);
  expect(selects('^cat', 'cat!')).toBe(true);
  expect(selects('^cat', 'a cat')).toBe(false);
  expect(selects('cat$', 'a cat')).toBe(true);
  expect(selects('cat$', 'cat!')).toBe(false);
  expect(selects('^cat$', 'cat')).toBe(true);
  expect(selects('^cat$', 'cats')).toBe(false);
  expect(selects('', 'anything')).toBe(true);
  expect(selects('^$', '')).toBe(true);
  expect(selects('^$', 'x')).toBe(false);
});

test('anchors belong to their own top-level alternative', () => {
  // "starts with ab" or "ends with yz"
  for (const [line, want] of [['abq', true], ['qab', false], ['qyz', true], ['yzq', false], ['q', false]] as const) {
    expect(selects('^ab|yz$', line)).toBe(want);
  }
  expect(selects('^a|b', 'xb')).toBe(true);
  expect(selects('^a|b', 'xa')).toBe(false);
});

test('groups, alternation (including an empty alternative) and repetition', () => {
  const p = '^(red|blue|)(fish|bird)$';
  for (const line of ['redfish', 'bluebird', 'fish', 'bird']) expect(selects(p, line)).toBe(true);
  for (const line of ['red', 'greenfish', 'redfishes', '']) expect(selects(p, line)).toBe(false);
  expect(selects('^(ab)*$', 'ababab')).toBe(true);
  expect(selects('^(ab)+$', '')).toBe(false);
  expect(selects('^colou?r$', 'color')).toBe(true);
  expect(selects('N.*S', 'from North to South')).toBe(true);
  expect(selects('N.*S', 'from South to North')).toBe(false);
});

test('intervals are exact', () => {
  for (const [p, lengths] of [
    ['a{0}', [0]], ['a{3}', [3]], ['a{13}', [13]], ['a{2,}', [2, 3, 9, 20]], ['a{2,4}', [2, 3, 4]], ['a{0,2}', [0, 1, 2]],
  ] as const) {
    for (let n = 0; n <= 20; n++) {
      expect(selects(`^${p}$`, 'a'.repeat(n))).toBe((lengths as readonly number[]).includes(n) || (p === 'a{2,}' && n >= 2));
    }
  }
  expect(selects('^(ab){2}c$', 'ababc')).toBe(true);
  expect(selects('^a{x$', 'a{x')).toBe(true); // a brace that starts no interval is just a brace
});

test('bracket expressions follow POSIX rules', () => {
  const yes = (p: string, line: string) => expect(selects(`^${p}$`, line)).toBe(true);
  const no = (p: string, line: string) => expect(selects(`^${p}$`, line)).toBe(false);
  yes('[abc]', 'b'); no('[abc]', 'd'); yes('[^abc]', 'd'); no('[^abc]', 'a');
  yes('[a-f0-9]+', 'c0ffee'); no('[a-f0-9]+', 'coffee');
  yes('[]x]', ']'); yes('[^]x]', 'y'); no('[^]x]', ']');
  yes('[a-]', '-'); yes('[-a]', '-');
  yes('[\\d]', '\\'); yes('[\\d]', 'd'); no('[\\d]', '5'); // no escapes inside brackets
  yes('[[:alpha:]]+', 'héllo'); no('[[:alpha:]]+', 'h3llo');
  yes('[[:digit:]]{3}', '042'); yes('[[:upper:]][[:lower:]]', 'Hi'); no('[[:upper:]][[:lower:]]', 'hI');
  yes('[[:space:][:punct:]]', ' '); yes('[[:space:][:punct:]]', '!'); no('[^[:alnum:]]', 'a');
  yes('[😀-😃]', '😁');
});

test('escapes', () => {
  expect(selects('^a\\.b$', 'a.b')).toBe(true);
  expect(selects('^a\\.b$', 'axb')).toBe(false);
  expect(selects('^\\(\\)\\|\\*\\$\\^$', '()|*$^')).toBe(true);
  expect(selects('^\\w+\\s\\d$', 'abc 7')).toBe(true);
  expect(selects('^\\W\\S\\D$', '!xy')).toBe(true);
});

test('unsupported or malformed patterns say why', () => {
  for (const [p, why] of [
    ['(a', 'missing )'], ['a)', 'unmatched )'], ['[abc', 'missing ]'], ['*a', 'nothing to repeat'], ['a|*', 'nothing to repeat'],
    ['{2}', 'nothing to repeat'], ['a{3,1}', 'bad repeat range'], ['a{2', 'unterminated {'], ['a{99}', 'too big'],
    ['[z-a]', 'bad range'], ['[[:nope:]]', 'unknown class'], ['[[.a.]]', 'not supported'], ['[[=a=]]', 'not supported'],
    ['\\', 'trailing backslash'], ['(a)\\1', 'backreferences'], ['\\<a\\>', 'word boundaries'], ['a\\b', 'word boundaries'],
    ['a^b', '^ only works'], ['(^a)', '^ only works'], ['a$b', '$ only works'], ['(a$)', '$ only works'], ['(?=a)', 'not supported'],
  ] as const) {
    expect(() => compile(p)).toThrow(why);
  }
});

test('typing character by character agrees with recomputing from scratch', () => {
  const alphabet = 'abc !';
  let seed = 7;
  const rand = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (const p of ['ab', '^ab', 'ab$', '^(a|b)*c$', 'a+b?c*', '(ab|a)(c|bc)', 'a{2,3}b', '[ab]+!', '^a|c$', '(a|)b', 'a.*c', '']) {
    for (let k = 0; k < 150; k++) {
      let line = '';
      for (let n = rand(9); n > 0; n--) line += alphabet[rand(alphabet.length)];
      const typed = machine(p);
      for (const ch of line) { typed.setText(typed.text + ch); typed.update(0.016); }
      const fresh = machine(p);
      fresh.replay(line);
      const nodes = (s: Sim) => s.cursors.map((c) => c.node).sort((a, b) => a - b).join();
      expect(nodes(typed)).toBe(nodes(fresh));
      // and both agree with JavaScript's engine on which lines are selected
      expect(fresh.accepted).toBe(new RegExp(p).test(line));
    }
  }
});

test('the coloured parts are the leftmost-longest matches', () => {
  expect(coloured('cat', 'a cat, a cat')).toEqual(['cat', 'cat']);
  expect(coloured('a|ab', 'xabx')).toEqual(['ab']); // longest, not first alternative
  expect(coloured('[0-9]+', 'tel 555 0199')).toEqual(['555', '0199']);
  expect(coloured('^[a-z]+', 'abc def')).toEqual(['abc']);
  expect(coloured('[a-z]+$', 'abc def')).toEqual(['def']);
  expect(coloured('x*', 'aaxxa')).toEqual(['xx']); // empty matches select the line but colour nothing
  expect(coloured('b.*d', 'abcdcda')).toEqual(['bcdcd']);
  expect(coloured('^ab|yz$', 'abyz')).toEqual(['ab', 'yz']);
  expect(coloured('😀+', 'a😀😀b')).toEqual(['😀😀']);
});

const GREP = '/usr/bin/grep';
test.skipIf(!existsSync(GREP))('agrees with the system grep -E on the supported subset', () => {
  const lines = ['', 'a', 'ab', 'abc', 'cab', 'a cat!', 'cats and dogs', 'ABC', 'Anno MDCC.', 'x-1', 'a.b', 'tel 555 0199',
    'aaaa', 'abab', 'b', 'bbb', 'a]b', 'a-b', 'héllo', '   ', 'a{2}', 'foo|bar', 'dog$', '^dog'];
  const patterns = ['a', 'ab', '^ab', 'ab$', '^ab$', '^$', 'a|b', '^a|b$', '(a|b)c', 'a*', 'a+b', 'ab?c', '(ab)+', '(ab)*c',
    'a.c', 'a.*c', '[abc]', '[^abc]', '[a-c]+', '[]a]', '[a-]', '[^]]', '[[:alpha:]]+', '[[:digit:]]+', '[[:upper:]]{2,}',
    '[[:space:]]', '[[:punct:]]', 'a{2}', 'a{2,}', 'a{1,3}b', '(ab){2}', 'a\\.b', '\\$', '\\^', 'o\\|b', 'a\\{2\\}',
    '[MDC]+\\.', 'c.t', '(cat|dog)s', '(a|ab)(c|bc)', '^(a|b)*$', '[0-9]+ [0-9]+', '(x|)a'];
  const run = (flag: string, p: string) => {
    const r = Bun.spawnSync([GREP, flag, '-e', p], { stdin: Buffer.from(lines.join('\n') + '\n'), env: { ...process.env, LC_ALL: 'en_US.UTF-8' } });
    return { code: r.exitCode, out: r.stdout.toString().split('\n').filter(Boolean) };
  };
  let compared = 0;
  for (const p of patterns) {
    const sel = run('-En', p);
    if (sel.code === 2) continue; // a spelling this grep rejects (e.g. BSD and empty alternatives)
    const expected = new Set(sel.out.map((l) => +l.split(':')[0]));
    lines.forEach((line, i) => {
      compared++;
      expect([p, line, selects(p, line)]).toEqual([p, line, expected.has(i + 1)]);
    });
    // and the coloured parts (BSD grep -o misreports matches after an anchored one, so skip ^)
    if (p.includes('^')) continue;
    const parts = new Map<number, string[]>();
    for (const l of run('-Eno', p).out) {
      const cut = l.indexOf(':');
      const n = +l.slice(0, cut);
      parts.set(n, [...(parts.get(n) ?? []), l.slice(cut + 1)]);
    }
    lines.forEach((line, i) => expect([p, line, coloured(p, line)]).toEqual([p, line, parts.get(i + 1) ?? []]));
  }
  expect(compared).toBeGreaterThan(500);
});
