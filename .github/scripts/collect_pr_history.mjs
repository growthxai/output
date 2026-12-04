#!/usr/bin/env node
/**
 * Collects the PR's review history (previous runs, changes since the last run, review threads, maintainer comments)
 * and prints it as Markdown for the review agent.
 * Env: GITHUB_REPOSITORY, HEAD_SHA. Arg: <pr-number>
 */
import { fetchChangedFiles, fetchPrConversation } from './pr_review_github.js';
import { findSummaryComment, formatPrHistory, parseReviewMarker } from './pr_review_history.js';

const prNumber = process.argv[2];
const repository = process.env.GITHUB_REPOSITORY;
const headSha = process.env.HEAD_SHA;

if ( !prNumber || !repository || !headSha ) {
  console.error( 'Usage: GITHUB_REPOSITORY=owner/name HEAD_SHA=<sha> collect_pr_history.mjs <pr-number>' );
  process.exit( 1 );
}

/**
 * Collect the files changed since the last reviewed commit; no files when the commits cannot be compared.
 * @param {string} baseSha
 * @returns {{ baseSha: string, files?: Array<object> }}
 */
const collectChanges = baseSha => {
  try {
    return { baseSha, files: fetchChangedFiles( repository, baseSha, headSha ) };
  } catch {
    return { baseSha };
  }
};

const { threads, comments } = fetchPrConversation( repository, prNumber );
const summary = findSummaryComment( comments );
const runs = summary ? parseReviewMarker( summary.body ) : [];
const lastRun = runs.at( -1 );

process.stdout.write( formatPrHistory( {
  runs,
  legacySummary: runs.length === 0 ? summary?.body : undefined,
  changes: lastRun ? collectChanges( lastRun.sha ) : null,
  threads,
  comments
} ) );
