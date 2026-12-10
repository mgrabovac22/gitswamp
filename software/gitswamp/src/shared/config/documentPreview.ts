import { fileExtension } from "@/shared/config/imagePreview"

/** Documents whose readable text can be compared (kept in step with the Rust document_text module). */
const DOCUMENT_EXTENSIONS = new Set(["pdf", "docx", "docm", "dotx", "dotm", "odt", "ott", "rtf"])

export function isDocumentFilePath(filePath: string): boolean {
  return DOCUMENT_EXTENSIONS.has(fileExtension(filePath))
}
