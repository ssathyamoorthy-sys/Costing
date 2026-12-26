// What the app tells people about. Everyone concerned always sees an alert in the app; under "Email
// alerts" an Admin decides whether it is emailed as well, and to which addresses besides theirs.
export const ALERTS = {
  quoteSubmitted: { label: 'Quote waiting for approval', goesTo: 'Whoever can approve it, and the manager of the merchandiser' },
  quoteReturned: { label: 'Quote sent back for correction', goesTo: 'The merchandiser and their manager' },
  quoteApproved: { label: 'Quote approved', goesTo: 'The merchandiser, and whoever locks quotes without approving them (Finance)' },
  quoteRejected: { label: 'Quote rejected', goesTo: 'The merchandiser' },
  quoteLocked: { label: 'Quote locked and finalised (CVN)', goesTo: 'The merchandiser' },
  quoteAssigned: { label: 'Quote assigned to someone else', goesTo: 'Who gets it, and who had it' },
  quoteBuying: { label: 'Yarn price changed, or greige to be bought, for one quote', goesTo: 'Whoever enters yarn rates without approving them (Purchase)' },
  rateSubmitted: { label: 'Yarn rate waiting for approval', goesTo: 'Whoever approves yarn rates' },
  rateDecided: { label: 'Yarn rate approved or rejected', goesTo: 'Who entered it' },
} as const;

export type AlertKey = keyof typeof ALERTS;
export const ALERT_KEYS = Object.keys(ALERTS) as AlertKey[];

/** "a@x.in, b@y.in" as it is stored, and back. */
export const splitAddresses = (stored: string) => stored.split(',').map((a) => a.trim()).filter(Boolean);
