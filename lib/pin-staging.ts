// Developer edits to a LIVE project are staged, not applied (Dec 2026).
//
// A developer's project that is already on the public map keeps showing its approved
// version while an edit waits for the super admin. The edit is stored on the pin as
// `pending_changes` (only the fields they changed, merged across several edits) and
// `pending_changes_at`. The super admin then:
//   • approves → the changes are written onto the pin, which stays live;
//   • rejects  → the changes are dropped, the live version stays, the developer sees why.
// Projects that are not live yet (new, or not approved) are edited directly, as before:
// they are hidden from the public map until approved anyway.
//
// The developer's own views (dashboard list, their Map Editor) show the pin with the
// staged changes on top, marked as waiting for approval. Public reads never see them
// (app/api/db strips them; the other routes read named fields only).

type Doc = Record<string, unknown>;

/** Fields a staged edit never carries: review / ownership bookkeeping. */
const BOOKKEEPING = new Set([
  '_id', 'id', 'number', 'owner_user_id', 'highlighted', 'pending_review', 'rejected', 'hidden',
  'created_at', 'updated_at', 'submitted_at', 'reviewed_at', 'reviewed_by', 'review_note',
  'delete_requested_at', 'delete_review_note', 'pending_changes', 'pending_changes_at', 'source', 'intake_project_id',
]);

/** On the public map right now (approved, shown). */
export const isLivePin = (p: Doc) => p.pending_review !== true && p.rejected !== true && p.hidden !== true;

/** The staged changes waiting for the super admin, or null. */
export function stagedChanges(p: Doc): Doc | null {
  const c = p.pending_changes;
  return c && typeof c === 'object' && !Array.isArray(c) && Object.keys(c).length ? (c as Doc) : null;
}

/** Only the editable fields of an edit (what gets staged). */
export function stageablePatch(patch: Doc): Doc {
  return Object.fromEntries(Object.entries(patch).filter(([k]) => !BOOKKEEPING.has(k)));
}

/** The $set that stages an edit on a live pin (merged with earlier staged edits). */
export function stageSet(existing: Doc, patch: Doc, at: string): Doc {
  return {
    pending_changes: { ...(stagedChanges(existing) || {}), ...stageablePatch(patch) },
    pending_changes_at: at, submitted_at: at, review_note: '',
  };
}

/** The pin as its developer sees it: staged changes on top, marked as waiting. */
export function withStaged<T extends Doc>(p: T): T {
  const c = stagedChanges(p);
  return c ? { ...p, ...c, pending_review: true } : p;
}

/** Counts a staged edit as waiting for approval (fields unchanged) — for lists and badges. */
export function markStaged<T extends Doc>(p: T): T {
  return stagedChanges(p) ? { ...p, pending_review: true } : p;
}

/** Clears a staged edit (after approval or rejection). */
export const CLEAR_STAGED = { pending_changes: null, pending_changes_at: '' };
