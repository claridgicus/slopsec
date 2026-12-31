import type { Finding } from "@slopsec/core";

/** Whether revalidation or a person has closed the finding, so nobody needs to act on it. */
export function isResolved(finding: Finding): boolean {
  switch (finding.revalidation?.verdict) {
    case "fixed":
    case "false-positive":
    case "accepted-risk":
    // The primary finding is still listed.
    case "duplicate":
      return true;
    default:
      return false;
  }
}
