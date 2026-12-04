#!/usr/bin/env node
/**
 * Renders structured PR review JSON to the markdown summary and posts it as a single sticky comment:
 * the previous summary is updated in place, with every run stored in a hidden marker for later runs.
 * Env: STRUCTURED_OUTPUT (JSON), GITHUB_REPOSITORY, HEAD_SHA. Arg: <pr-number>
 */
import { renderReviewMarkdown } from './pr_review_markdown.js';
import { fetchPrConversation, runGh } from './pr_review_github.js';
import { MAX_COMMENT_LENGTH, buildReviewMarker, buildRunHistory, findSummaryComment, parseReviewMarker } from './pr_review_history.js';

const prNumber = process.argv[2];
const raw = process.env.STRUCTURED_OUTPUT ?? '';
const repository = process.env.GITHUB_REPOSITORY;
const headSha = process.env.HEAD_SHA;

if ( !prNumber || !repository || !headSha ) {
  console.error( 'Usage: STRUCTURED_OUTPUT=\'{...}\' GITHUB_REPOSITORY=owner/name HEAD_SHA=<sha> post_pr_review_comment.mjs <pr-number>' );
  process.exit( 1 );
}

if ( !raw ) {
  console.log( 'No structured_output — skipping comment.' );
  process.exit( 0 );
}

const data = JSON.parse( raw );
const summary = renderReviewMarkdown( data );
const previous = findSummaryComment( fetchPrConversation( repository, prNumber ).comments );
const runs = buildRunHistory( {
  runs: previous ? parseReviewMarker( previous.body ) : [],
  run: { sha: headSha, date: new Date().toISOString(), verdict: data.verdict, findings: data.findings ?? [] },
  maxLength: MAX_COMMENT_LENGTH - summary.length
} );
const body = `${summary}${buildReviewMarker( runs )}\n`;

const output = previous ?
  runGh( [ 'api', '-X', 'PATCH', `repos/${repository}/issues/comments/${previous.databaseId}`, '-f', `body=${body}`, '--jq', '.html_url' ] ) :
  runGh( [ 'pr', 'comment', prNumber, '--repo', repository, '--body', body ] );
console.log( output.trim() );
