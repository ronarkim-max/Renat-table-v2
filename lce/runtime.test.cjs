'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const cli = path.join(__dirname, 'cli.cjs');
const fixture = path.join(__dirname, 'project.fixture.json');
const producer = process.env.RENAT_AI_PRODUCER;
const node = (file, args, input) => spawnSync(process.execPath, [file, ...args],
  { encoding: 'utf8', input, timeout: 10_000 });
const table = (...args) => node(cli, args);

function result(run) {
  assert.equal(run.status, 0, run.stderr || String(run.error));
  return JSON.parse(run.stdout);
}

function tempDir(context) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renat-lce-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('direct edit saves a new revision and replays independently', context => {
  const before = fs.readFileSync(fixture);
  const revision = path.join(tempDir(context), 'v1.json');
  assert.equal(result(table('inspect', fixture)).output, 11);
  const edited = result(table('edit', fixture, 'gain', '-3', revision));
  assert.equal(edited.output, -14);
  assert.equal(edited.revision, 1);
  assert.deepEqual(result(table('inspect', revision)), edited);
  assert.deepEqual(fs.readFileSync(fixture), before);
  assert.match(table('edit', fixture, 'gain', '4', revision).stderr, /EEXIST/);
  assert.equal(result(table('inspect', revision)).output, -14);
  assert.equal(result(table('inspect', fixture)).output, 11);
});

test('rejects stale, divergent, protected, unknown and out-of-range commands', context => {
  const dir = tempDir(context);
  const first = path.join(dir, 'first.json');
  const sibling = path.join(dir, 'sibling.json');
  const commandFile = path.join(dir, 'command.json');
  const output = path.join(dir, 'denied.json');
  const state = result(table('edit', fixture, 'gain', '3', first));
  result(table('edit', fixture, 'gain', '4', sibling));
  const valid = {
    schema: state.schema, op: 'set-parameter', projectId: state.projectId,
    expectedRevision: state.revision, expectedRevisionHash: state.revisionHash,
    parameter: 'gain', value: 5,
  };
  const rejected = [
    [fixture, valid, /stale/],
    [sibling, valid, /stale/],
    [first, { ...valid, parameter: 'offset' }, /protected/],
    [first, { ...valid, value: 101 }, /invalid parameter/],
    [first, { ...valid, parameter: 'execute' }, /invalid parameter/],
    [first, { ...valid, projectId: 'other' }, /ID mismatch/],
    [first, { ...valid, code: 'unexpected' }, /unexpected or missing fields/],
  ];
  for (const [project, command, message] of rejected) {
    fs.writeFileSync(commandFile, JSON.stringify(command));
    const denied = table('apply', project, commandFile, output);
    assert.equal(denied.status, 1);
    assert.match(denied.stderr, message);
    assert.equal(fs.existsSync(output), false);
  }
  assert.equal(result(table('inspect', first)).output, 16);
});

test('rejects unpinned modules and oversized project input', context => {
  const file = path.join(tempDir(context), 'project.json');
  const project = JSON.parse(fs.readFileSync(fixture, 'utf8'));
  project.module.sha256 = '0'.repeat(64);
  fs.writeFileSync(file, JSON.stringify(project));
  assert.match(table('inspect', file).stderr, /hash mismatch/);
  fs.writeFileSync(file, ' '.repeat(16 * 1024 + 1));
  assert.match(table('inspect', file).stderr, /exceeds 16 KiB/);
});

test('RENAT AI proposal → Table preview → apply → direct edit → replay',
  { skip: producer ? false : 'set RENAT_AI_PRODUCER to the sibling checkout genesis/propose.cjs' },
  context => {
    const dir = tempDir(context);
    const command = path.join(dir, 'command.json');
    const accepted = path.join(dir, 'accepted.json');
    const manual = path.join(dir, 'manual.json');
    const target = table('inspect', fixture).stdout;
    assert.equal(node(producer, ['offset', '4'], target).status, 1);
    const proposal = result(node(producer, ['gain', '3'], target));
    fs.writeFileSync(command, JSON.stringify(proposal));
    const preview = result(table('preview', fixture, command));
    assert.equal(preview.output, 16);
    assert.equal(result(table('inspect', fixture)).output, 11);
    assert.deepEqual(result(table('apply', fixture, command, accepted)), preview);
    assert.match(table('apply', accepted, command, manual).stderr, /stale/);
    const edited = result(table('edit', accepted, 'gain', '4', manual));
    assert.equal(edited.output, 21);
    assert.deepEqual(result(table('inspect', manual)), edited);
  });
