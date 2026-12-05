#!/usr/bin/env node
// A stand-in for whisper.cpp's whisper-cli in tests: takes the same arguments the chat-media
// job passes (-m model -f input.wav -l en -t N -nt -np -otxt -of <out>), checks the model and
// input exist (a WAV file), and writes "<out>.txt" with the same words every time. It also
// checks it was given only PATH in its environment, as the job promises.
import fs from 'node:fs';

const TRANSCRIPT = 'Who moved the ice chest';

const args = process.argv.slice(2);
const value = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};

const model = value('-m');
const input = value('-f');
const out = value('-of');
if (!model || !fs.existsSync(model)) {
  process.stderr.write(`error: failed to open model '${model}'\n`);
  process.exit(1);
}
if (!input || !fs.existsSync(input)) {
  process.stderr.write(`error: input file not found '${input}'\n`);
  process.exit(2);
}
if (!args.includes('-otxt') || !out) {
  process.stderr.write('error: expected -otxt and -of\n');
  process.exit(3);
}
const head = fs.readFileSync(input).subarray(0, 4).toString('latin1');
if (head !== 'RIFF') {
  process.stderr.write('error: failed to read WAV file\n');
  process.exit(4);
}
if (process.env.PATH === undefined || Object.keys(process.env).some((k) => k === 'HOME')) {
  // The job runs tools with only PATH in their environment.
  process.stderr.write('error: unexpected environment\n');
  process.exit(5);
}
fs.writeFileSync(`${out}.txt`, ` ${TRANSCRIPT}\n`);
