import { step, z } from '@outputai/core';

export const fetchTickets = step( {
  name: 'fetchTickets',
  description: 'Fetches tickets updated since a date',
  inputSchema: z.string(),
  outputSchema: z.array( z.string() ),
  fn: async () => []
} );
