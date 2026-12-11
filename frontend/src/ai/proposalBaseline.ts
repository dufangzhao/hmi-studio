import { sameEtag } from '../app/screenSync'
import type { ScreenJson, ScreenProposal, TagsProposal } from '../contracts'
import { stableJson } from '../core/stableJson'

export const STALE_SCREEN_PROPOSAL = '画布在提案生成后已发生变化，请让 AI 基于最新草稿重新生成提案'
export const STALE_TAGS_PROPOSAL = '点表在提案生成后已发生变化，请让 AI 基于最新点表重新生成提案'

export interface ScreenProposalBaseline {
  signature: string
  etag: string | null
}

export function screenBaselineSignature({ id, title, themeOverride, canvas, nodes, edges }: ScreenJson): string {
  return stableJson({ id, title, themeOverride: themeOverride ?? null, canvas, nodes, edges })
}

export function isScreenProposalStale(
  proposal: ScreenProposal, baseline: ScreenProposalBaseline, current: ScreenProposalBaseline,
): boolean {
  return baseline.signature !== current.signature ||
    !matchesVersion(baseline.etag, current.etag) ||
    (!proposal.fromDraft && !matchesVersion(proposal.baseEtag, baseline.etag))
}

export function matchesVersion(base: string | null, current: string | null): boolean {
  return Boolean(base && current && sameEtag(base, current))
}

export function tagsProposalIfMatch(proposal: TagsProposal, currentEtag: string | null): string | null {
  if (!matchesVersion(proposal.baseEtag, currentEtag)) return null
  // The proposal carries the raw digest from the server's project snapshot.
  return `"${proposal.baseEtag.replace(/^"(.*)"$/, '$1')}"`
}
