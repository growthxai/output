import { workflow, z } from '@outputai/core';
import { fetchTickets } from './steps.js';

export default workflow( {
  name: 'zendesk_sync',
  description: 'Syncs open Zendesk tickets',
  inputSchema: z.object( { since: z.string() } ),
  outputSchema: z.object( { count: z.number() } ),
  fn: async ( { since } ) => ( { count: ( await fetchTickets( since ) ).length } )
} );
