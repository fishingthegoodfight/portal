/**
 * Therapists' W-9s: required for FTGF scholarship clients, uploaded in the
 * portal to the private therapist-w9 bucket, in the therapist's own folder.
 * Only the therapist and Therapy Support managers can open one; a manager's
 * every opening is logged (therapy_admin_w9_path). See the 2026-12-16 "W-9
 * upload" entry in schema-changes.sql.
 */

export const W9_BUCKET = "therapist-w9";
export const W9_MAX_BYTES = 10 * 1024 * 1024;
export const IRS_W9_URL = "https://www.irs.gov/pub/irs-pdf/fw9.pdf";
export const W9_ACCEPT = "application/pdf,image/jpeg,image/png";

/** The file's extension as the bucket allows it, or null. */
export function w9Extension(file: File): "pdf" | "jpg" | "png" | null {
  if (file.type === "application/pdf") return "pdf";
  if (file.type === "image/jpeg") return "jpg";
  if (file.type === "image/png") return "png";
  return null;
}

/** Why a chosen file can't be used, or null. */
export function w9FileProblem(file: File): string | null {
  if (!w9Extension(file)) return "Upload a PDF, or a JPG or PNG photo of the signed form.";
  if (file.size > W9_MAX_BYTES) return "That file is over 10 MB. Try a PDF or a smaller photo.";
  return null;
}
