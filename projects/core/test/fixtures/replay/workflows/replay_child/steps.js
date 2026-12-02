import { step, z } from '@outputai/core';

export const double = step( {
  name: 'double',
  description: 'Doubles a number',
  inputSchema: z.number(),
  outputSchema: z.number(),
  fn: async value => value * 2
} );
