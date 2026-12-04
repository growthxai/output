import { step, z } from '@outputai/core';

export const notifyTeam = step( {
  name: 'notifyTeam',
  description: 'Posts a message to the team channel',
  inputSchema: z.string(),
  outputSchema: z.void(),
  fn: async () => {}
} );
