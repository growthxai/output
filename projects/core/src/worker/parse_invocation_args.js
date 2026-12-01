/**
 * Parses the arguments `bin/worker.sh` passes to the worker: the caller directory, then the user flags.
 *
 * @param {string[]} [argv] - Process arguments
 * @returns {{ callerDir: string, buildOnly: boolean }}
 */
export const parseInvocationArgs = ( argv = process.argv ) => ( {
  callerDir: argv[2],
  buildOnly: argv.slice( 3 ).includes( '--check' )
} );
