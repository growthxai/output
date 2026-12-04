import { workflow, z } from '@outputai/core';
import { draftPost, publishPost } from './steps.js';
import { notifyTeam } from '../../shared/steps/notify.js';

export default workflow( {
  name: 'blog_writer',
  description: 'Drafts and publishes a blog post',
  inputSchema: z.object( { topic: z.string() } ),
  outputSchema: z.object( { url: z.string() } ),
  fn: async ( { topic } ) => {
    const draft = await draftPost( topic );
    const url = await publishPost( draft );
    await notifyTeam( url );
    return { url };
  }
} );
