import * as AI from 'ai';
import { loadPrompt } from './prompt/loader.js';
import { wrapImageGeneration, wrapStream, wrapTextGeneration } from './utils/wrap.js';
import { loadAiSdkTextOptions, loadAiSdkImageOptions } from './ai_sdk_options.js';
import { drainStream } from './utils/stream.js';
import { loadSkills } from './utils/skills.js';
import { extractProviderToolIds } from './utils/tools.js';
import { assertCompleteOutput } from './utils/output.js';
import * as Validator from './validations.js';

export const generateText = async args => {
  const { promptFile, promptObject, variables, promptDir, ...aiOptions } = Validator.parseGenerateTextArgs( args );
  const prompt = promptObject ?? loadPrompt( promptFile, variables, promptDir );
  const skills = loadSkills( prompt );
  const options = loadAiSdkTextOptions( { prompt, skills, ...aiOptions } );
  const toolIdsByName = extractProviderToolIds( options.tools );

  return wrapTextGeneration( {
    name: 'generateText',
    prompt,
    toolIdsByName,
    fn: async ( { onStepEndHook } ) => assertCompleteOutput( await AI.generateText( {
      ...options,
      onStepEnd: onStepEndHook
    } ), options.output )
  } );
};

export const streamText = args => {
  const { promptFile, promptObject, variables, promptDir, onEnd, onError, onChunk, ...aiOptions } = Validator.parseStreamTextArgs( args );
  const prompt = promptObject ?? loadPrompt( promptFile, variables, promptDir );
  const skills = loadSkills( prompt );
  const options = loadAiSdkTextOptions( { prompt, skills, ...aiOptions } );
  const toolIdsByName = extractProviderToolIds( options.tools );

  return wrapStream( {
    name: 'streamText',
    prompt,
    toolIdsByName,
    abortSignal: aiOptions.abortSignal,
    fn: ( { onEndHook, onErrorHook, onStepEndHook, onAbortHook } ) => AI.streamText( {
      ...options,
      ...( onChunk && { onChunk } ),
      onStepEnd: onStepEndHook,
      onAbort: onAbortHook,
      onEnd: response => onEndHook( response, onEnd ),
      onError: event => onErrorHook( event, error => onError?.( { ...event, error } ) )
    } )
  } );
};

/**
 * Generates a completed text response over streaming transport, invoking `onChunk` as parts arrive.
 */
export const generateTextWithStreaming = async args => {
  const { promptFile, promptObject, variables, promptDir, onChunk, ...aiOptions } = Validator.parseGenerateTextWithStreamingArgs( args );
  const prompt = promptObject ?? loadPrompt( promptFile, variables, promptDir );
  const skills = loadSkills( prompt );
  const options = loadAiSdkTextOptions( { prompt, skills, ...aiOptions } );
  const toolIdsByName = extractProviderToolIds( options.tools );

  return wrapTextGeneration( {
    name: 'generateTextWithStreaming',
    prompt,
    toolIdsByName,
    fn: async ( { onStepEndHook } ) => {
      const state = { response: null };
      const stream = AI.streamText( {
        ...options,
        ...( onChunk && { onChunk } ),
        onStepEnd: onStepEndHook,
        onEnd: res => {
          state.response = res;
        },
        onError: _ => {} // Suppress AI-SDK console printing
      } );

      await drainStream( stream, aiOptions.abortSignal );

      if ( !state.response ) {
        throw new Error( 'Streaming completed without a response.' );
      }

      state.response.output = await stream.output;
      return assertCompleteOutput( state.response, options.output );
    }
  } );
};

export const generateImage = async args => {
  const { promptFile, promptObject, promptDir, variables, ...aiOptions } = Validator.parseGenerateImageArgs( args );
  const prompt = promptObject ?? loadPrompt( promptFile, variables, promptDir );

  return wrapImageGeneration( {
    name: 'generateImage',
    prompt,
    fn: () => AI.generateImage( loadAiSdkImageOptions( { prompt, ...aiOptions } ) )
  } );
};
