/**
 * Public surface of the `io` layer.
 *
 * Persistence, versioning and validation. The one place that knows what a project file
 * looks like — the runtime classes are free to be reorganised as long as the two
 * mapping functions here are kept in step.
 */

export {
  PROJECT_FORMAT,
  PROJECT_VERSION,
  type EffectFile,
  type LoopFile,
  type PatternFile,
  type ProjectFile,
  type StepFile,
  type TimeSignatureFile,
  type TrackFile,
} from './schema';

export { MIGRATIONS, migrateToCurrent, type Migration } from './migrations';

export {
  ProjectValidationError,
  asArray,
  asBoolean,
  asNumber,
  asNumberMap,
  asRecord,
  asString,
} from './validate';

export {
  loadProject,
  parseProject,
  patternToRuntime,
  readProjectFile,
  serializeProject,
  stringifyProject,
  validateProject,
  type LoadOptions,
  type LoadReport,
} from './project';
