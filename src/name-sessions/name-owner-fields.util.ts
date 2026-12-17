// BR-NAME-14 follow-up: only the session owner or an admin may change these
// fields or delete the session. Candidates, ratings, ballots and checks stay open.
export const NAME_OWNER_ONLY_FIELDS = [
  'title',
  'brief',
  'namingGoal',
  'productDescription',
  'lanes',
  'shortlistIds',
  'runnerUpCandidateId',
  'decisionNote',
  'participationMode',
] as const;

export function touchesOwnerOnlyFields(dto: object): boolean {
  const record = dto as Record<string, unknown>;
  return NAME_OWNER_ONLY_FIELDS.some((key) => record[key] !== undefined);
}

if (require.main === module) {
  const checks: Array<[string, boolean]> = [
    ['title is owner-only', touchesOwnerOnlyFields({ title: 'x' })],
    ['shortlist is owner-only', touchesOwnerOnlyFields({ shortlistIds: [] })],
    ['null runner-up is owner-only', touchesOwnerOnlyFields({ runnerUpCandidateId: null })],
    ['brief is owner-only', touchesOwnerOnlyFields({ brief: 'b' })],
    ['candidates stay open', !touchesOwnerOnlyFields({ candidates: [{}] })],
    ['empty patch stays open', !touchesOwnerOnlyFields({})],
  ];
  const failed = checks.filter(([, ok]) => !ok);
  if (failed.length) {
    console.error('name-owner-fields.util failed:', failed.map(([n]) => n).join(', '));
    process.exit(1);
  }
  console.log(`name-owner-fields.util ok (${checks.length})`);
}
