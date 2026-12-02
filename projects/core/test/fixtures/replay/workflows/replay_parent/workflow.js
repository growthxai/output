import { sleep, workflow, z } from '@outputai/core';
import { condition, defineSignal, defineUpdate, setHandler } from '@temporalio/workflow';
import replayChild from '../replay_child/workflow.js';
import { double, notifyWorkflow } from './steps.js';

const addSignal = defineSignal( 'add' );
const setUpdate = defineUpdate( 'set' );

export default workflow( {
  name: 'replay_parent',
  description: 'Runs steps, a child workflow, a signal, an update, a timer and a continue-as-new, so its histories cover them all',
  inputSchema: z.object( { round: z.number() } ),
  outputSchema: z.object( { total: z.number() } ),
  fn: async ( { round }, context ) => {
    const state = { total: 0, signals: 0, isUpdated: false };
    setHandler( addSignal, ( { value } ) => {
      state.total += value;
      state.signals++;
    } );
    setHandler( setUpdate, ( { value } ) => {
      state.total += value;
      state.isUpdated = true;
      return state.total;
    } );

    const [ a, b ] = await Promise.all( [ double( round ), double( round + 1 ) ] );
    const childResult = await replayChild( { value: a + b } );
    await notifyWorkflow();
    await condition( () => state.signals === 2 && state.isUpdated );
    await sleep( '1s' );

    if ( round < 1 ) {
      return context.control.continueAsNew( { round: round + 1 } );
    }
    return { total: state.total + childResult };
  }
} );
