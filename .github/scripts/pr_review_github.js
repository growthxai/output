import { execFileSync } from 'node:child_process';

const conversationQuery = `
query( $owner: String!, $name: String!, $number: Int! ) {
  repository( owner: $owner, name: $name ) {
    pullRequest( number: $number ) {
      reviewThreads( last: 100 ) {
        nodes {
          isResolved
          isOutdated
          path
          line
          originalLine
          comments( first: 50 ) {
            nodes { author { login } authorAssociation body createdAt }
          }
        }
      }
      comments( last: 100 ) {
        nodes { databaseId author { login } authorAssociation body createdAt }
      }
    }
  }
}`;

/**
 * Run the GitHub CLI and return its stdout. Throws when it exits non-zero.
 * @param {string[]} args
 * @returns {string}
 */
export const runGh = args => execFileSync( 'gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 } );

/**
 * Fetch the PR's review threads (with replies) and its top-level comments.
 * Logins come from GraphQL, so bots appear without the `[bot]` suffix.
 * @param {string} repository - `owner/name`
 * @param {string} prNumber
 * @returns {{ threads: Array<object>, comments: Array<object> }}
 */
export const fetchPrConversation = ( repository, prNumber ) => {
  const [ owner, name ] = repository.split( '/' );
  const response = JSON.parse( runGh( [
    'api', 'graphql',
    '-f', `owner=${owner}`,
    '-f', `name=${name}`,
    '-F', `number=${prNumber}`,
    '-f', `query=${conversationQuery}`
  ] ) );
  const pr = response.data.repository.pullRequest;
  return {
    threads: pr.reviewThreads.nodes.map( thread => ( { ...thread, comments: thread.comments.nodes } ) ),
    comments: pr.comments.nodes
  };
};

/**
 * Fetch the files changed between two commits, with their patches.
 * @param {string} repository - `owner/name`
 * @param {string} baseSha
 * @param {string} headSha
 * @returns {Array<{ filename: string, status: string, patch?: string }>}
 */
export const fetchChangedFiles = ( repository, baseSha, headSha ) => JSON.parse( runGh( [
  'api', `repos/${repository}/compare/${baseSha}...${headSha}`,
  '--jq', '[ .files[] | { filename, status, patch } ]'
] ) );
