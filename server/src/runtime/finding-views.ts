/**
 * Cách nhìn một hồ sơ: minh chứng hiển thị được và dạng trình bày.
 */
import { EvidenceObject, Finding } from '../../../shared/contracts';
import { appState } from './state';

export function availableEvidencesForFinding(findingId: string): EvidenceObject[] {
  return appState.evidences.filter(evidence => evidence.findingId === findingId && evidence.status === 'AVAILABLE');
}

/** Metadata for a pending scan stays visible to scoped users, while only AVAILABLE objects count
 * toward workflow eligibility or can be streamed through the content proxy. */
export function visibleEvidencesForFinding(findingId: string): EvidenceObject[] {
  return appState.evidences.filter(evidence => evidence.findingId === findingId && evidence.status !== 'REVOKED');
}

export function reportPresentationForFinding(finding: Finding) {
  const pinnedChannel = appState.reportChannelVersions.find(version => version.id === finding.channelVersionId)?.snapshot;
  const currentChannel = appState.reportChannels.find(channel => channel.id === finding.channelId);
  const template = (pinnedChannel ?? currentChannel)?.schemaConfig?.formTemplate;
  return {
    evidenceRequired: template?.allowEvidenceAttachments !== false,
    presentationMode: template?.presentationMode ?? 'CASE_REVIEW' as const,
  };
}

