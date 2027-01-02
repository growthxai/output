import * as AI from 'ai';

/**
 * Rejects a structured output from a response that ended at the output limit: the object can fit the schema and still be cut short.
 * Plain text is left to the caller, who reads `finishReason`.
 *
 * @param {object} response - Completed AI SDK text response
 * @param {object} [output] - Output spec of the call
 * @returns {object} The same response
 * @throws {import('ai').NoObjectGeneratedError}
 */
export const assertCompleteOutput = ( response, output ) => {
  if ( !output || output.name === 'text' || response.finishReason !== 'length' ) {
    return response;
  }
  throw new AI.NoObjectGeneratedError( {
    message: 'No object generated: the response hit the output limit.',
    text: response.text,
    response: response.response,
    usage: response.usage,
    finishReason: response.finishReason
  } );
};
