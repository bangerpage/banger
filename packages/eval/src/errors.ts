/**
 * Failure of an eval command.
 * `exitCode` 2 is a problem with usage or the environment (bad flag, npm failure, no `claude`, label collision);
 * 1 is a problem with the content of the results (an invalid run).
 */
export class EvalError extends Error {
  constructor(
    readonly exitCode: 1 | 2,
    message: string,
  ) {
    super(message);
    this.name = "EvalError";
  }
}
