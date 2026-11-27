// main.ts — driver for the diff-speed entry. The harness runs `node /bot/main.ts`
// (node22). It reads every case from /input/cases.json (a JSON array of {id, input}),
// answers each one alone with run() from solve.js, and writes /output/answers.json:
// a JSON array of the answers, one per case and in the cases' order.
// Outside a container MAKEFUN_INPUT_DIR and MAKEFUN_OUTPUT_DIR stand in for
// /input and /output.
//
// Mount-point safe: the output directory is created (a no-op when it already exists,
// as the grader's /output mount does), then only the destination file is removed
// before writing — the directory itself is never removed, because the grader's
// /output is a mount point and removing it fails EBUSY.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

// V8's incremental marking off, set before solve.js is imported so all of its work
// runs under it (the rules: the house baseline runs with --no-incremental-marking,
// and an entry may tune V8's flags too).
setFlagsFromString('--no-incremental-marking');

/** solve.js, imported by its URL (a .js module carries no types) and typed by its contract. */
const { run } = (await import(new URL('./solve.js', import.meta.url).href)) as { run: (input: unknown) => unknown };

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const cases = JSON.parse(readFileSync(join(INPUT_DIR, 'cases.json'), 'utf8')) as { id: string; input: unknown }[];
// Pre-allocated (one slot per case, filled by index) so the answers array never
// grows and reallocates while the four large patch strings accumulate.
const answers: unknown[] = new Array(cases.length);
for (let i = 0; i < cases.length; i++) answers[i] = run(cases[i].input);
mkdirSync(OUTPUT_DIR, { recursive: true });
const target = join(OUTPUT_DIR, 'answers.json');
rmSync(target, { force: true });
writeFileSync(target, JSON.stringify(answers));
