import type { DiffHunk } from "./diffHunk"

export interface FileDiff {
  path: string
  old_path: string | null
  status: string
  hunks: DiffHunk[]
  is_binary: boolean
}

export interface BinarySideInfo {
  exists: boolean
  size: number
  id: string
}

export interface BinaryDiffInfo {
  old: BinarySideInfo
  new: BinarySideInfo
}

/** A run of text inside a changed document paragraph; `changed` marks the differing words. */
export interface DocumentTextSegment {
  text: string
  changed: boolean
}

export type DocumentRowKind = "same" | "added" | "removed" | "modified"

/** One paragraph (or PDF line) of a document comparison. */
export interface DocumentDiffRow {
  kind: DocumentRowKind
  old_line: number | null
  new_line: number | null
  text?: string
  old_segments?: DocumentTextSegment[]
  new_segments?: DocumentTextSegment[]
}

export interface DocumentSideInfo {
  exists: boolean
  size: number
  pages: number | null
  lines: number
  truncated: boolean
  error: string | null
}

export interface DocumentDiff {
  format: string
  old: DocumentSideInfo
  new: DocumentSideInfo
  rows: DocumentDiffRow[]
  added: number
  removed: number
  modified: number
  rows_truncated: boolean
}
