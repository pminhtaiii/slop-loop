import { reviewPolicy } from './pr-review-policy.mjs';
import { changedLines } from './pr-workflow-status.mjs';

export const query = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
  number url title body state isDraft headRefName headRefOid baseRefName mergeable mergeStateStatus reviewDecision
  reviews(last:100){pageInfo{hasPreviousPage} nodes{id submittedAt body author{login __typename} state commit{oid}}}
  reviewThreads(first:100){pageInfo{hasNextPage} nodes{id isResolved isOutdated comments(first:1){nodes{url body author{login} pullRequestReview{id}}}}}
}}}`;

export function observeReviewPolicy({ git, head, pr }) {
  const { reviewable } = changedLines(git('diff', '--numstat', '--no-renames', `origin/main...${head}`));
  const policy = reviewPolicy({ reviewableLines: reviewable, reviews: pr.reviews.nodes, threads: pr.reviewThreads.nodes });
  // Incomplete history cannot establish the first review or a finding count.
  if (pr.reviews.pageInfo.hasPreviousPage || pr.reviewThreads.pageInfo.hasNextPage)
    return {
      ...policy,
      decision: 'MANUAL_REVIEW',
      firstReview: null,
      secondReviewNeeded: false,
      suggestedRequests: 0,
      reason: 'Review history exceeds the bounded page; inspect manually before applying merge-timing advice.',
    };
  return policy;
}
