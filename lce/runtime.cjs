'use strict';

const { createHash } = require('node:crypto');
const manifest = require('./affine.json');

const schema = manifest.abi;
const modulePin = {
  id: manifest.id,
  version: manifest.version,
  sha256: createHash('sha256').update(JSON.stringify(manifest)).digest('hex'),
};
const parameters = new Map(manifest.parameters.map(parameter => [parameter.id, parameter]));
const primitives = new Map([
  ['multiply', (value, parameter) => value * parameter],
  ['add', (value, parameter) => value + parameter],
]);

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function requireFields(record, expected) {
  requireCondition(record && Object.getPrototypeOf(record) === Object.prototype,
    'expected an object');
  const keys = Object.keys(record);
  requireCondition(keys.length === expected.length &&
    expected.every(key => Object.hasOwn(record, key)), 'unexpected or missing fields');
}

function validateValue(name, value) {
  const parameter = parameters.get(name);
  requireCondition(parameter && Number.isSafeInteger(value) &&
    value >= parameter.min && value <= parameter.max, 'invalid parameter or value');
}

function validateProject(project) {
  requireFields(project, ['schema', 'projectId', 'revision', 'module', 'input',
    'parameters', 'protectedParameters']);
  requireCondition(project.schema === schema, 'unsupported project schema');
  requireCondition(typeof project.projectId === 'string' &&
    /^[a-zA-Z0-9_-]{1,64}$/.test(project.projectId), 'invalid project ID');
  requireCondition(Number.isSafeInteger(project.revision) && project.revision >= 0,
    'invalid revision');
  requireFields(project.module, Object.keys(modulePin));
  requireCondition(Object.keys(modulePin).every(key => project.module[key] === modulePin[key]),
    'unknown module or module hash mismatch');
  requireCondition(Number.isSafeInteger(project.input) && Math.abs(project.input) <= 10_000,
    'invalid input');
  requireFields(project.parameters, [...parameters.keys()]);
  for (const [name, value] of Object.entries(project.parameters)) validateValue(name, value);
  requireCondition(Array.isArray(project.protectedParameters) &&
    project.protectedParameters.length <= parameters.size &&
    new Set(project.protectedParameters).size === project.protectedParameters.length &&
    project.protectedParameters.every(name => parameters.has(name)), 'invalid protected parameters');
}

function render(project) {
  validateProject(project);
  let output = project.input;
  for (const step of manifest.program) {
    output = primitives.get(step.op)(output, project.parameters[step.parameter]);
  }
  return output;
}

function projectHash(project) {
  const snapshot = [project.schema, project.projectId, project.revision,
    modulePin.sha256, project.input, [...parameters.keys()].map(id => project.parameters[id]),
    [...project.protectedParameters].sort()];
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

function inspect(project) {
  const output = render(project);
  return {
    schema,
    projectId: project.projectId,
    revision: project.revision,
    revisionHash: projectHash(project),
    output,
    controls: manifest.parameters.map(parameter => ({
      ...parameter,
      value: project.parameters[parameter.id],
      editable: !project.protectedParameters.includes(parameter.id),
    })),
  };
}

function edit(project, command) {
  validateProject(project);
  requireFields(command, ['schema', 'op', 'projectId', 'expectedRevision',
    'expectedRevisionHash', 'parameter', 'value']);
  requireCondition(command.schema === schema && command.op === 'set-parameter',
    'unsupported command');
  requireCondition(command.projectId === project.projectId, 'project ID mismatch');
  requireCondition(command.expectedRevision === project.revision &&
    command.expectedRevisionHash === projectHash(project), 'stale revision');
  requireCondition(project.revision < Number.MAX_SAFE_INTEGER, 'revision exhausted');
  validateValue(command.parameter, command.value);
  requireCondition(!project.protectedParameters.includes(command.parameter),
    'protected parameter');
  return {
    ...project,
    revision: project.revision + 1,
    parameters: { ...project.parameters, [command.parameter]: command.value },
  };
}

module.exports = { edit, inspect, modulePin, render, schema };
