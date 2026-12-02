import { step, z } from '@outputai/core';
import { getCurrentWorkflowHandle } from '@outputai/core/temporal';

export const double = step( {
  name: 'double',
  description: 'Doubles a number',
  inputSchema: z.number(),
  outputSchema: z.number(),
  fn: async value => value * 2
} );

export const notifyWorkflow = step( {
  name: 'notifyWorkflow',
  description: 'Sends a signal and an update to the running workflow from a Temporal client',
  outputSchema: z.number(),
  fn: async () => {
    const handle = getCurrentWorkflowHandle();
    await handle.signal( 'add', { value: 1 } );
    return handle.executeUpdate( 'set', { args: [ { value: 10 } ] } );
  }
} );
