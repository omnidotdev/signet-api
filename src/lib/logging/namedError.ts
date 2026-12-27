/**
 * An error whose name says which known failure it is. Logs carry an error's
 * name and status, never its message (see `describeError`), so a failure only
 * its message told apart is named instead
 * @param name - What failed, in the shape of a class name
 * @param message - The error's message
 * @param statusCode - HTTP status of the answer that failed, if there was one
 */
const namedError = (
  name: string,
  message: string,
  statusCode?: number,
): Error =>
  Object.assign(new Error(message), {
    name,
    ...(statusCode !== undefined && { statusCode }),
  });

export default namedError;
