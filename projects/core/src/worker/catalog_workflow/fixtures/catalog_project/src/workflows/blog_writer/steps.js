import { step, z } from '@outputai/core';

export const publishPost = step( {
  name: 'publishPost',
  description: 'Publishes a draft',
  inputSchema: z.string(),
  outputSchema: z.string(),
  fn: async draft => `https://blog.example.com/${draft.length}`
} );

export const draftPost = step( {
  name: 'draftPost',
  description: 'Drafts a post about a topic',
  inputSchema: z.string(),
  outputSchema: z.string(),
  fn: async topic => `A post about ${topic}`
} );
