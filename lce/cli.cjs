'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { inspect, edit, schema } = require('./runtime.cjs');

function readJson(file) {
  const sizeLimit = 16 * 1024;
  const fd = fs.openSync(file, 'r');
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('expected a regular input file');
    const buffer = Buffer.alloc(sizeLimit + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = fs.readSync(fd, buffer, size, buffer.length - size, null);
      if (count === 0) break;
      size += count;
    }
    if (size > sizeLimit) throw new Error('input exceeds 16 KiB');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)));
  } finally {
    fs.closeSync(fd);
  }
}

function saveNew(file, project) {
  const target = path.resolve(file);
  const temporary = path.join(path.dirname(target), '.lce-' + randomUUID());
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(project, null, 2) + '\n');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.linkSync(temporary, target);
  } finally {
    try {
      fs.unlinkSync(temporary);
    } catch (error) {
      process.stderr.write('temporary snapshot cleanup failed: ' + error.message + '\n');
    }
  }
}

function main([action, projectFile, ...args]) {
  if (action === 'inspect' && projectFile && args.length === 0) {
    return inspect(readJson(projectFile));
  }
  if (action === 'preview' && projectFile && args.length === 1) {
    return inspect(edit(readJson(projectFile), readJson(args[0])));
  }
  if (action === 'apply' && projectFile && args.length === 2) {
    const candidate = edit(readJson(projectFile), readJson(args[0]));
    const observation = inspect(candidate);
    saveNew(args[1], candidate);
    return observation;
  }
  if (action === 'edit' && projectFile && args.length === 3 && /^-?\d+$/.test(args[1])) {
    const project = readJson(projectFile);
    const current = inspect(project);
    const candidate = edit(project, {
      schema,
      op: 'set-parameter',
      projectId: project.projectId,
      expectedRevision: project.revision,
      expectedRevisionHash: current.revisionHash,
      parameter: args[0],
      value: Number(args[1]),
    });
    const observation = inspect(candidate);
    saveNew(args[2], candidate);
    return observation;
  }
  throw new Error('usage: inspect PROJECT | preview PROJECT COMMAND | apply PROJECT COMMAND NEW_FILE | edit PROJECT PARAMETER INTEGER NEW_FILE');
}

try {
  process.stdout.write(JSON.stringify(main(process.argv.slice(2))) + '\n');
} catch (error) {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
}
