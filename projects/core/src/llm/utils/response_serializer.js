import { Logger } from '#runtime_logger';
import { clone } from '#helpers/object';
import { calculateBase64FileSize, serializeImagesFromResponse } from './image.js';

const fileContentTypes = [ 'file', 'reasoning-file' ];

/** Replaces the file data of a content part with its size and media type */
const serializeContentPart = part => {
  if ( !fileContentTypes.includes( part?.type ) ) {
    return part;
  }
  return { ...part, file: { size: calculateBase64FileSize( part.file?.base64 ), mediaType: part.file?.mediaType } };
};

/** Keeps the step fields useful to debug, dropping the request, the raw bodies, the response messages and the contexts */
const serializeStep = step => ( {
  stepNumber: step?.stepNumber,
  model: step?.model,
  content: ( step?.content ?? [] ).map( serializeContentPart ),
  finishReason: step?.finishReason,
  usage: step?.usage,
  warnings: step?.warnings,
  providerMetadata: step?.providerMetadata,
  response: { id: step?.response?.id, timestamp: step?.response?.timestamp }
} );

/** Reads the parsed output, which is a getter that throws on the generateText result when there is none */
const readOutput = response => {
  try {
    return response?.output;
  } catch {
    return undefined; // eslint-disable-line consistent-return
  }
};

/**
 * Serializes an AI SDK text response (generateText result, or the streamText end event) to a plain object.
 *
 * Every top level field of the response derives from its steps, so only the steps are kept. The parsed output is added only when it differs from the text of the last step, which happens with structured output.
 *
 * @param {object} response - AI SDK text response
 * @returns {{ steps: object[], output?: unknown } | null} The serialized response, null if it fails
 */
export const serializeTextResponse = response => {
  try {
    const steps = response?.steps ?? [];
    const output = readOutput( response );
    const hasStructuredOutput = output !== undefined && output !== steps.at( -1 )?.text;
    return clone( {
      steps: steps.map( serializeStep ),
      ...( hasStructuredOutput && { output } )
    } );
  } catch ( error ) {
    Logger.error( 'Text response serialization failed', { namespace: 'LLM', error: error?.message || String( error ) } );
    return null;
  }
};

/**
 * Serializes an AI SDK generateImage result to a plain object, replacing each image with its size and media type.
 *
 * @param {object} response - AI SDK generateImage result
 * @returns {object | null} The serialized response, null if it fails
 */
export const serializeImageResponse = response => {
  try {
    return clone( {
      images: serializeImagesFromResponse( response ),
      usage: response?.usage,
      warnings: response?.warnings,
      providerMetadata: response?.providerMetadata,
      responses: ( response?.responses ?? [] ).map( r => ( { modelId: r?.modelId, timestamp: r?.timestamp } ) )
    } );
  } catch ( error ) {
    Logger.error( 'Image response serialization failed', { namespace: 'LLM', error: error?.message || String( error ) } );
    return null;
  }
};

/**
 * Serializes an AI SDK response by shape: image results (`images` array) use the image serializer, everything else the text serializer.
 *
 * @param {object} response - AI SDK text or image response
 * @returns {object | null} The serialized response, null if it fails
 */
export const serializeResponse = response =>
  ( Array.isArray( response?.images ) ? serializeImageResponse : serializeTextResponse )( response );
