type Tone = "gray" | "sky" | "blue" | "green" | "amber" | "red";

/** One place that decides how every status in the app is colored. */
const TONES: Record<string, Tone> = {
  // contacts
  PENDING: "gray", REVIEWED: "sky", APPROVED: "green", CONTACTED: "blue", REPLIED: "green", UNSUBSCRIBED: "red", SUPPRESSED: "red", INVALID: "red",
  // campaigns
  DRAFT: "gray", PREPARING: "sky", AWAITING_APPROVAL: "amber", SCHEDULED: "sky", RUNNING: "blue", PAUSED: "amber", COMPLETED: "green", CANCELLED: "gray",
  // recipients / jobs
  SELECTED: "gray", GENERATED: "sky", GENERATION_FAILED: "red", REJECTED: "amber", QUEUED: "blue", SENDING: "sky", SENT: "green", FAILED: "red", BOUNCED: "red", EXCLUDED: "gray",
  // events not already listed
  GENERATED_EVENT: "sky", RETRY_SCHEDULED: "amber", SKIPPED_SUPPRESSED: "gray",
  // connections / sync
  ACTIVE: "green", REVOKED: "red", ERROR: "red", IDLE: "gray", SYNCING: "sky", OK: "green",
};

export const statusLabel = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ");

export function StatusBadge({ status, label, className = "" }: { status: string; label?: string; className?: string }) {
  return <span className={`badge badge-${TONES[status] ?? "gray"} ${className}`}>{label ?? statusLabel(status)}</span>;
}
