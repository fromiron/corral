import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Interface density guard: Settings › General › Interface density reaches the session's tool
// panels (workbench.md). A kit control in a tool panel takes its size from the size scope; a
// fixed small size is kept only where the kit itself puts a small control inside a larger
// layout for that role, and each such place is named below with its reason.

const root = join(import.meta.dirname, '..', '..', '..');

/** The tool panels' source files, by panel family. */
const panels: Record<string, string[]> = {
  changes: [
    'apps/studio/src/workbench/SessionChangesPanel.tsx',
    'apps/studio/src/pages/changes/ReviewPage.tsx',
    'apps/studio/src/pages/changes/FileDiff.tsx',
    'packages/react/src/components/FileChangeRow.tsx',
    'apps/studio/src/pages/changes/CommentsPanel.tsx',
    'apps/studio/src/pages/changes/DecisionPanel.tsx',
    'apps/studio/src/workbench/GitPanel.tsx',
    'apps/studio/src/workbench/GitConflicts.tsx',
    'apps/studio/src/workbench/GitHunks.tsx',
    'apps/studio/src/workbench/GitSequence.tsx',
    'apps/studio/src/workbench/CheckpointPanel.tsx',
    'apps/studio/src/workbench/ChecksView.tsx',
    'apps/studio/src/workbench/HunkActions.tsx',
    'apps/studio/src/workbench/HunkNavigator.tsx',
    'apps/studio/src/workbench/ReviewCommentForm.tsx',
    'apps/studio/src/workbench/LineRangePopover.tsx',
    'apps/studio/src/pages/changes/LspProposals.tsx',
    'apps/studio/src/workbench/EditProposalReview.tsx',
    'apps/studio/src/pages/FilesViews.tsx',
    'apps/studio/src/pages/changes/brief/ProofBrief.tsx',
    'apps/studio/src/pages/changes/brief/BriefBlock.tsx',
    'packages/react/src/components/Provenance.tsx',
    'apps/studio/src/pages/changes/brief/CriteriaMatrix.tsx',
    'apps/studio/src/pages/changes/brief/ChecksCompare.tsx',
    'apps/studio/src/pages/changes/brief/VisualCompare.tsx',
    'apps/studio/src/pages/review/BriefReviewPage.tsx',
    'apps/studio/src/workbench/HarnessProposalDialog.tsx',
    'apps/studio/src/workbench/RegressionEvalDialog.tsx',
    'apps/studio/src/workbench/PullRequestRow.tsx',
    'apps/studio/src/workbench/PullRequestDialog.tsx',
    'apps/studio/src/workbench/PullRequestCaptures.tsx',
    'apps/studio/src/workbench/PullRequestLineage.tsx',
    'apps/studio/src/pages/changes/ComparisonSearch.tsx',
  ],
  pullRequests: [
    'apps/studio/src/workbench/pr/PullRequestPanel.tsx',
    'apps/studio/src/workbench/pr/PullRequestPanelHeader.tsx',
    'apps/studio/src/workbench/pr/PullRequestBriefSyncBar.tsx',
    'apps/studio/src/workbench/pr/PullRequestSummaryTab.tsx',
    'apps/studio/src/workbench/pr/PullRequestTimelineTab.tsx',
    'apps/studio/src/workbench/pr/PullRequestCodeTab.tsx',
    'apps/studio/src/workbench/pr/PullRequestPatchView.tsx',
    'apps/studio/src/workbench/pr/PullRequestCheckCounts.tsx',
    'apps/studio/src/workbench/pr/PullRequestChecksTab.tsx',
    'apps/studio/src/workbench/pr/PullRequestMetadata.tsx',
    'apps/studio/src/workbench/pr/ReadError.tsx',
  ],
  files: [
    'apps/studio/src/workbench/FilePanel.tsx',
    'apps/studio/src/workbench/FileTree.tsx',
    'apps/studio/src/workbench/FilePreview.tsx',
    'apps/studio/src/workbench/DocumentPanel.tsx',
    'apps/studio/src/workbench/DocumentHeader.tsx',
    'apps/studio/src/workbench/DockDocumentPanel.tsx',
    'apps/studio/src/workbench/QuickOpen.tsx',
    'apps/studio/src/workbench/ContentSearch.tsx',
    'apps/studio/src/workbench/documents/WriterHeld.tsx',
    'apps/studio/src/workbench/session/DocumentTab.tsx',
    'apps/studio/src/workbench/session/OriginalDocumentTab.tsx',
  ],
  dock: [
    'apps/studio/src/workbench/WorkbenchToolsPanel.tsx',
    'apps/studio/src/workbench/terminals/TerminalScreen.tsx',
    'apps/studio/src/workbench/terminals/EndTerminalDialog.tsx',
    'apps/studio/src/workbench/WorkbenchTasks.tsx',
    'apps/studio/src/workbench/DeploymentTasks.tsx',
    'apps/studio/src/workbench/PreviewView.tsx',
    'apps/studio/src/workbench/PreviewFeedback.tsx',
    'apps/studio/src/workbench/PreviewLeases.tsx',
    'apps/studio/src/workbench/ServicePreview.tsx',
    'apps/studio/src/workbench/ProblemsPanel.tsx',
    'apps/studio/src/workbench/WorktreeCommandPanel.tsx',
  ],
  runs: [
    'apps/studio/src/pages/run/RunPage.tsx',
    'apps/studio/src/workbench/RunSummary.tsx',
    'apps/studio/src/workbench/TraceConsultations.tsx',
    'apps/studio/src/workbench/ConsultationDetail.tsx',
    'apps/studio/src/workbench/RunTaskTimeline.tsx',
    'apps/studio/src/workbench/RunTimeChart.tsx',
    'apps/studio/src/workbench/RunStatusCards.tsx',
    'apps/studio/src/workbench/RunResultVersions.tsx',
    'apps/studio/src/workbench/ExecutionEvidence.tsx',
    'apps/studio/src/workbench/session/SessionPanels.tsx',
    'packages/react/src/components/RunView.tsx',
    'packages/react/src/components/RunResults.tsx',
    'packages/react/src/components/Timeline.tsx',
    'packages/react/src/components/ExecutionTranscript.tsx',
    'packages/react/src/components/RunAgentList.tsx',
    'packages/react/src/components/WorkPlanPanel.tsx',
    'packages/react/src/components/CommandReceipts.tsx',
    'packages/react/src/components/ApprovalPanel.tsx',
    'packages/react/src/components/InteractionPanel.tsx',
    'packages/react/src/components/RequestCard.tsx',
    'packages/react/src/components/QuestionsPanel.tsx',
    'packages/react/src/components/UsageInspector.tsx',
    'packages/react/src/components/RunCanvas.tsx',
    'packages/react/src/components/GraphViewport.tsx',
  ],
  meeting: [
    'apps/studio/src/pages/meeting/MeetingPage.tsx',
    'apps/studio/src/pages/meeting/MeetingActions.tsx',
    'apps/studio/src/pages/meeting/MeetingMessage.tsx',
    'apps/studio/src/pages/meeting/AnswerCard.tsx',
    'apps/studio/src/pages/meeting/CollaborationSources.tsx',
    'apps/studio/src/pages/meeting/BlindDeck.tsx',
    'apps/studio/src/workbench/session/composer/meeting.tsx',
    'apps/studio/src/workbench/session/composer/RecipientChips.tsx',
    'apps/studio/src/workbench/MeetingEvidence.tsx',
    'apps/studio/src/workbench/MeetingHandoff.tsx',
    'apps/studio/src/workbench/MeetingParticipants.tsx',
    'apps/studio/src/workbench/MeetingDiagnostics.tsx',
    'apps/studio/src/pages/meeting/board/MeetingBoard.tsx',
    'apps/studio/src/pages/meeting/board/DecisionGate.tsx',
    'apps/studio/src/pages/meeting/board/RoundNotes.tsx',
    'apps/studio/src/pages/meeting/board/DecisionRail.tsx',
    'apps/studio/src/workbench/plan/PlanOptionsPanel.tsx',
  ],
  // The browser tab's annotation overlay (its own page over the page area).
  annotate: [
    'apps/studio/src/annotate/Overlay.tsx',
    'apps/studio/src/annotate/NoteCard.tsx',
    'apps/studio/src/annotate/StyleView.tsx',
  ],
  conversation: [
    'apps/studio/src/workbench/ComposerSurface.tsx',
    'apps/studio/src/workbench/session/Composer.tsx',
    'apps/studio/src/workbench/session/composer/ComposerNotices.tsx',
    'apps/studio/src/workbench/session/composer/ComposerTools.tsx',
    'apps/studio/src/workbench/session/composer/ComposerCard.tsx',
    'apps/studio/src/workbench/session/composer/dialogs.tsx',
    'apps/studio/src/workbench/session/ComposerQueue.tsx',
    'apps/studio/src/workbench/session/ComposerStatus.tsx',
    'apps/studio/src/workbench/session/SessionEntries.tsx',
    'apps/studio/src/workbench/session/EntryStatus.tsx',
    'apps/studio/src/workbench/ChatView.tsx',
    'apps/studio/src/workbench/RunMessage.tsx',
    'apps/studio/src/workbench/TurnProcess.tsx',
    'apps/studio/src/workbench/RunRow.tsx',
    'apps/studio/src/workbench/MessageBranch.tsx',
    'apps/studio/src/workbench/RefusalHelp.tsx',
    'apps/studio/src/workbench/RunChanges.tsx',
    'apps/studio/src/workbench/TextAttachments.tsx',
    'apps/studio/src/workbench/ImageAttachments.tsx',
    'apps/studio/src/workbench/context/ContextAttachments.tsx',
    'apps/studio/src/workbench/session/composer/AsideCard.tsx',
    'apps/studio/src/workbench/session/composer/PromptStash.tsx',
    'apps/studio/src/workbench/widgets/AttachedReferences.tsx',
    'apps/studio/src/workbench/browser/NoteChips.tsx',
    'apps/studio/src/workbench/widgets/ChatWidgets.tsx',
    'apps/studio/src/workbench/widgets/OverviewWidgets.tsx',
    'apps/studio/src/workbench/session/WorkEntry.tsx',
    'apps/studio/src/workbench/ArchivedSessionNotice.tsx',
    'apps/studio/src/workbench/WorkFolderNotice.tsx',
    'apps/studio/src/workbench/ProjectMaterials.tsx',
    'apps/studio/src/workbench/TerminalWriterNotice.tsx',
    'packages/react/src/components/CopyTextButton.tsx',
    'apps/studio/src/workbench/HarnessActions.tsx',
  ],
};

/**
 * The places that stay small on purpose, each with the kit recipe it follows. `near` is matched
 * against the control's own JSX element.
 */
const keptSmall: { file: string; near: RegExp }[] = [
  // A file row's provenance badge: the kit DiffReview's file rows carry compact badges.
  { file: 'packages/react/src/components/FileChangeRow.tsx', near: /provenance\./ },
  // The target chip in the quick open field: the kit CommandMenu keeps its field chips compact.
  { file: 'apps/studio/src/workbench/QuickOpen.tsx', near: /id=\{targetId\}/ },
  // The run header's actions and the run side panel's close: the kit AgentRun screen keeps its
  // header's Stop, Run options and side panel toggle, and its side panel's close, compact.
  { file: 'apps/studio/src/pages/run/RunPage.tsx', near: /'closeDetails'/ },
  { file: 'apps/studio/src/pages/run/RunPage.tsx', near: /ref=\{detailsButton\}/ },
  { file: 'apps/studio/src/pages/run/RunPage.tsx', near: /run-respond/ },
  { file: 'apps/studio/src/pages/run/RunPage.tsx', near: /onOpenExecution\(failedExecution\)/ },
  { file: 'apps/studio/src/pages/run/RunPage.tsx', near: /leadingIcon=\{Play\}/ },
  // Beside the empty view's own compact action.
  { file: 'apps/studio/src/pages/run/RunPage.tsx', near: /getState\(\)\.open\(runId\)/ },
  // Both actions on the trace header follow its compact controls.
  {
    file: 'apps/studio/src/workbench/session/SessionPanels.tsx',
    near: /^<Button\b(?=.*\bsize="compact").*\bdata-trace-requests=/s,
  },
  {
    file: 'apps/studio/src/workbench/session/SessionPanels.tsx',
    near: /onFollowRun\(elsewhere\.runId\)/,
  },
  // An approval's decision row: the kit permission card and the kit AgentRun side panel's
  // approval card keep Reject and Approve compact.
  { file: 'packages/react/src/components/ApprovalPanel.tsx', near: /<SizeScope size="compact">/ },
  // A question's and an extension prompt's answer row: the same request card, so the same row.
  { file: 'packages/react/src/components/RequestCard.tsx', near: /<SizeScope size="compact">/ },
  // The card's quiet way to its details stands at the start of that row.
  { file: 'packages/react/src/components/ApprovalPanel.tsx', near: /-details`/ },
  // A question's attach button sits under its answer field, quieter than the answer it adds to.
  { file: 'packages/react/src/components/InteractionPanel.tsx', near: /'answerAttachFiles'/ },
  // The approval card's subject chips sit in a line of caption text above that row; a chip
  // larger than the decision it leads to reads as the main action.
  { file: 'packages/react/src/components/ApprovalPanel.tsx', near: /onOpenArtifact\(id\)/ },
  // The decision board's cards: each card ends in its ruling row (Adopt, Reject, Choose), which
  // the kit permission card keeps compact, and a lane holds many of them side by side.
  {
    file: 'apps/studio/src/pages/meeting/board/MeetingBoard.tsx',
    near: /<SizeScope size="compact">/,
  },
  // Map zoom controls over the run graph, as the kit canvas screen's zoom controls.
  { file: 'packages/react/src/components/GraphViewport.tsx', near: /labels\.zoomIn/ },
  { file: 'packages/react/src/components/GraphViewport.tsx', near: /labels\.zoomOut/ },
  { file: 'packages/react/src/components/GraphViewport.tsx', near: /labels\.fit/ },
  // The run graph's Map and List pair over the same stage: the kit records screen keeps its
  // view switch compact, and the pair matches the zoom controls it shares the stage with.
  { file: 'packages/react/src/components/RunCanvas.tsx', near: /onDisplayChange\(option\)/ },
  // The meeting's top bar actions: the kit path bar keeps its actions compact.
  { file: 'apps/studio/src/pages/meeting/MeetingActions.tsx', near: /onView\('chat'\)/ },
  { file: 'apps/studio/src/pages/meeting/MeetingActions.tsx', near: /onView\('board'\)/ },
  { file: 'apps/studio/src/pages/meeting/MeetingActions.tsx', near: /'sessionActions'/ },
  // The Brief reader's way back to its conversation is a top bar action, compact as the kit
  // path bar keeps its actions.
  {
    file: 'apps/studio/src/pages/review/BriefReviewPage.tsx',
    near: /variant="ghost" size="compact" render=\{conversationLink\}/,
  },
  // The blind deck's header is a caption line over the answers: its arrangement pair are the
  // kit's smallest quiet buttons, as in a sent message's meta line.
  { file: 'apps/studio/src/pages/meeting/BlindDeck.tsx', near: /<SizeScope size="compact">/ },
  // The meeting composer's action row: the kit composer's slot controls are compact.
  { file: 'apps/studio/src/workbench/session/composer/meeting.tsx', near: /'attachmentActions'/ },
  {
    file: 'apps/studio/src/workbench/session/composer/meeting.tsx',
    near: /size="compact"\s+variant="ghost"/,
  },
  // The recipients row above the composer card: its chips are the composer's chips.
  {
    file: 'apps/studio/src/workbench/session/composer/RecipientChips.tsx',
    near: /data-recipient=\{recipient\}/,
  },
  // The collaborate and blind round toggles are the same slot controls, icons when narrow.
  {
    file: 'apps/studio/src/workbench/session/composer/meeting.tsx',
    near: /aria-pressed=\{Boolean\(collaboration\)\}/,
  },
  {
    file: 'apps/studio/src/workbench/session/composer/meeting.tsx',
    near: /aria-pressed=\{blind\}/,
  },
  // Narrow, the plan request is the kit composer's icon slot control.
  {
    file: 'apps/studio/src/workbench/session/composer/meeting.tsx',
    near: /aria-label=\{t\('summarise'\)\}/,
  },
  // An icon button inside a chip.
  { file: 'apps/studio/src/workbench/session/composer/meeting.tsx', near: /'removeEvidence'/ },
  {
    file: 'apps/studio/src/workbench/session/composer/ComposerNotices.tsx',
    near: /'removeReference'/,
  },
  { file: 'apps/studio/src/workbench/TextAttachments.tsx', near: /'removeQuote'/ },
  // A collected page note's chip among the composer's chips: its opener and its remove.
  {
    file: 'apps/studio/src/workbench/browser/NoteChips.tsx',
    near: /className="min-w-0 gap-1 px-1.5"/,
  },
  { file: 'apps/studio/src/workbench/browser/NoteChips.tsx', near: /'removeNote'/ },
  // The kit's inline Banner uses compact actions inside the composer slot, including router links.
  { file: 'apps/studio/src/workbench/ComposerSurface.tsx', near: /^<Banner\b/ },
  // The request composer's action row: the kit composer's slot controls are compact.
  {
    file: 'apps/studio/src/workbench/session/composer/ComposerTools.tsx',
    near: /'attachmentActions'/,
  },
  { file: 'apps/studio/src/workbench/session/composer/ComposerTools.tsx', near: /'workFolder'/ },
  {
    file: 'apps/studio/src/workbench/session/composer/ComposerCard.tsx',
    near: /^<Button\b(?=.*\bsize="icon-compact").*\bdata-testid="composer-stop"/s,
  },
  {
    file: 'apps/studio/src/workbench/session/ComposerQueue.tsx',
    near: /<SizeScope size="compact">/,
  },
  { file: 'apps/studio/src/workbench/WorkFolderNotice.tsx', near: /working-copy-chip/ },
  // A sent message's meta line is caption-sized: its text buttons are the kit's smallest quiet
  // ones, like the actions in a run row's line, never controls the size of the composer's.
  { file: 'apps/studio/src/workbench/session/EntryStatus.tsx', near: /<SizeScope size="compact">/ },
  // Its icon actions stand in the same line, so an empty line does not push the reply away.
  {
    file: 'apps/studio/src/workbench/session/SessionEntries.tsx',
    near: /<SizeScope size="compact">/,
  },
  // A turn that did not finish offers its two actions under one caption line, not a form's footer.
  {
    file: 'apps/studio/src/workbench/session/SessionEntries.tsx',
    near: /^<Button\b(?=.*\bonClick=\{resend\})/s,
  },
  {
    file: 'apps/studio/src/workbench/session/SessionEntries.tsx',
    near: /^<Button\b(?=.*\beditRequest\()/s,
  },
  // The annotation note beside a page's element is a small composer: its controls are the kit
  // composer's slot controls, compact (its text keeps the body size).
  { file: 'apps/studio/src/annotate/NoteCard.tsx', near: /<SizeScope size="compact">/ },
  // Its style view is a part of that note, beside it: the same compact controls.
  { file: 'apps/studio/src/annotate/StyleView.tsx', near: /<SizeScope size="compact">/ },
  // A file's view and comment controls stand in its changed-file row, like the kit
  // DiffReview's file rows.
  { file: 'apps/studio/src/pages/changes/FileDiff.tsx', near: /<SizeProvider size="compact">/ },
  // The copy button over a code block: an icon button inside a field.
  { file: 'packages/react/src/components/CopyTextButton.tsx', near: /code \?/ },
  // An answer's attachment chip: its remove button sits inside the caption-sized chip.
  { file: 'packages/react/src/components/InteractionPanel.tsx', near: /answerRemoveAttachment/ },
  // A pin's "Truncated" mark sits on its name row beside the byte size: a caption-sized badge,
  // like the kit DiffReview's file row badges.
  {
    file: 'apps/studio/src/workbench/context/ContextAttachments.tsx',
    near: /<SizeScope size="compact">/,
  },
  // An aside is a note inside the composer, not a turn: the kit permission card's compact
  // controls and badge, and its answer in the compact Markdown step.
  {
    file: 'apps/studio/src/workbench/session/composer/AsideCard.tsx',
    near: /<SizeScope size="compact">/,
  },
  // The stash list opens from a composer chip: its rows' Restore and Delete are the kit
  // composer's slot controls, compact.
  {
    file: 'apps/studio/src/workbench/session/composer/PromptStash.tsx',
    near: /<SizeScope size="compact">/,
  },
  // The attached references under a reply are caption rows with their state badges, like the
  // kit DiffReview's file rows.
  {
    file: 'apps/studio/src/workbench/widgets/AttachedReferences.tsx',
    near: /<SizeScope size="compact">/,
  },
];

/** Fixed kit sizes, also inside a size expression: the compact steps. */
const fixedSize =
  /\bsize=(?:"|\{[^}]*')(?:compact|icon-compact)(?:"|'[^}]*\})|useSize\('compact'\)|typeClasses\.compact/g;

/** The JSX element a match sits in, from its `<` to the `>` that closes the opening tag. */
function element(body: string, index: number): string {
  let start = body.lastIndexOf('<', index);
  while (start > 0 && !/[A-Za-z]/.test(body[start + 1] ?? ''))
    start = body.lastIndexOf('<', start - 1);
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < body.length; i++) {
    const c = body[i] as string;
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return body.slice(start, i + 1);
  }
  return body.slice(start, index);
}

/** Markdown prose takes a reading size (chat, reader, compact), not a control size. */
const prose = /^<(?:SafeMarkdown|MessageBody)\b/;

function fixedSizes(file: string, body: string) {
  return [...body.matchAll(fixedSize)]
    .map((match) => ({
      file,
      line: body.slice(0, match.index).split('\n').length,
      size: match[0],
      element: match[0].startsWith('size') ? element(body, match.index) : match[0],
    }))
    .filter((place) => !prose.test(place.element));
}

const found = Object.values(panels)
  .flat()
  .flatMap((file) => fixedSizes(file, readFileSync(join(root, file), 'utf8')));
const kept = (place: { file: string; element: string }) =>
  keptSmall.find((entry) => entry.file === place.file && entry.near.test(place.element));

describe('interface density guard', () => {
  it('passes no fixed size to a tool panel control outside the named exceptions', () => {
    expect(
      found.filter((place) => !kept(place)).map((p) => `${p.file}:${p.line}: ${p.size}`),
    ).toEqual([]);
  });

  it('names each exception once, and every named exception still exists', () => {
    for (const entry of keptSmall)
      expect(
        found.filter((place) => place.file === entry.file && entry.near.test(place.element)),
        `${entry.file} ${entry.near}`,
      ).toHaveLength(1);
  });

  it('finds a fixed size on a multi-line element, in a render prop and in an expression', () => {
    const body = [
      '<Button',
      '  variant="ghost"',
      '  size="compact"',
      '  onClick={() => go(a > b)}',
      '>',
      '<MenuTrigger render={<Button size="icon-compact" aria-label={t("more")} />} />',
      "const label = useSize('compact').type;",
      "<Button size={code ? 'icon-compact' : 'icon'} />",
      '<Button size="icon" />',
      '<Select size="compact" />',
      "<SafeMarkdown text={text} size={sessionId ? 'chat' : 'compact'} />",
    ].join('\n');
    expect(fixedSizes('x.tsx', body).map((p) => [p.line, p.size, p.element])).toEqual([
      [
        3,
        'size="compact"',
        '<Button\n  variant="ghost"\n  size="compact"\n  onClick={() => go(a > b)}\n>',
      ],
      [6, 'size="icon-compact"', '<Button size="icon-compact" aria-label={t("more")} />'],
      [7, "useSize('compact')", "useSize('compact')"],
      [
        8,
        "size={code ? 'icon-compact' : 'icon'}",
        "<Button size={code ? 'icon-compact' : 'icon'} />",
      ],
      [10, 'size="compact"', '<Select size="compact" />'],
    ]);
  });
});
