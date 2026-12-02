import { workflow, z } from '@outputai/core';
import { getExternalWorkflowHandle, workflowInfo } from '@temporalio/workflow';
import { double } from './steps.js';

export default workflow( {
  name: 'replay_child',
  description: 'Child of replay_parent, which signals its parent from the workflow',
  inputSchema: z.object( { value: z.number() } ),
  outputSchema: z.number(),
  fn: async ( { value } ) => {
    const result = await double( value );
    await getExternalWorkflowHandle( workflowInfo().parent.workflowId ).signal( 'add', { value: result } );
    return result;
  }
} );
