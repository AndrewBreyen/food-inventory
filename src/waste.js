export const wasteReasons = [
  { id: 'expired', label: 'Expired' },
  { id: 'spoiled', label: 'Spoiled or went bad' },
  { id: 'disliked', label: "Didn't like" },
  { id: 'forgot', label: 'Forgot about it' },
  { id: 'leftovers', label: 'Too much or leftovers' },
  { id: 'other', label: 'Other' },
];

export const unknownWasteReason = 'unknown';

const wasteReasonLabels = Object.fromEntries([
  ...wasteReasons.map(reason => [reason.id, reason.label]),
  [unknownWasteReason, 'No reason given'],
]);

export function isWasteReason(value) {
  return wasteReasons.some(reason => reason.id === value);
}

export function wasteReasonLabel(value) {
  return wasteReasonLabels[value] || 'Other';
}
