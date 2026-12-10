mod pdf;
mod rtf;

use std::borrow::Cow;
use std::io::Read;

pub const MAX_DOCUMENT_BYTES: u64 = 48 * 1024 * 1024;
pub const MAX_DOCUMENT_TEXT_BYTES: usize = 1024 * 1024;
const MAX_INFLATED_BYTES: usize = 64 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DocumentKind {
    Pdf,
    Word,
    OpenDocument,
    Rtf,
}

impl DocumentKind {
    pub fn from_path(path: &str) -> Option<Self> {
        let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
        let (_, extension) = name.rsplit_once('.')?;
        match extension.to_ascii_lowercase().as_str() {
            "pdf" => Some(Self::Pdf),
            "docx" | "docm" | "dotx" | "dotm" => Some(Self::Word),
            "odt" | "ott" => Some(Self::OpenDocument),
            "rtf" => Some(Self::Rtf),
            _ => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Pdf => "PDF",
            Self::Word => "Word",
            Self::OpenDocument => "OpenDocument",
            Self::Rtf => "RTF",
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ExtractedText {
    pub text: String,
    pub truncated: bool,
    pub pages: Option<u32>,
}

pub fn extract_text(kind: DocumentKind, bytes: &[u8]) -> Result<ExtractedText, String> {
    let mut sink = TextSink::new(MAX_DOCUMENT_TEXT_BYTES);
    let pages = match kind {
        DocumentKind::Pdf => Some(pdf::extract(bytes, &mut sink)?),
        DocumentKind::Word => {
            let xml = zip_entry(bytes, "word/document.xml")?
                .ok_or("This file has no Word document body (word/document.xml).")?;
            xml_text(&xml, XmlDialect::Word, &mut sink);
            None
        }
        DocumentKind::OpenDocument => {
            let xml = zip_entry(bytes, "content.xml")?
                .ok_or("This file has no OpenDocument body (content.xml).")?;
            xml_text(&xml, XmlDialect::OpenDocument, &mut sink);
            None
        }
        DocumentKind::Rtf => {
            rtf::extract(bytes, &mut sink)?;
            None
        }
    };
    let truncated = sink.truncated;
    Ok(ExtractedText { text: sink.finish(), truncated, pages })
}

pub(crate) struct TextSink {
    out: String,
    limit: usize,
    truncated: bool,
}

impl TextSink {
    fn new(limit: usize) -> Self {
        Self { out: String::with_capacity(limit.min(64 * 1024)), limit, truncated: false }
    }

    pub(crate) fn push_str(&mut self, text: &str) {
        if self.truncated || text.is_empty() {
            return;
        }
        let room = self.limit.saturating_sub(self.out.len());
        if text.len() <= room {
            self.out.push_str(text);
            return;
        }
        let mut end = room;
        while end > 0 && !text.is_char_boundary(end) {
            end -= 1;
        }
        self.out.push_str(&text[..end]);
        self.truncated = true;
    }

    pub(crate) fn push(&mut self, ch: char) {
        let mut buffer = [0u8; 4];
        self.push_str(ch.encode_utf8(&mut buffer));
    }

    pub(crate) fn newline(&mut self) {
        self.push('\n');
    }

    pub(crate) fn space(&mut self) {
        if !self.out.is_empty() && !self.out.ends_with(char::is_whitespace) {
            self.push(' ');
        }
    }

    pub(crate) fn at_line_start(&self) -> bool {
        self.out.is_empty() || self.out.ends_with('\n')
    }

    pub(crate) fn is_full(&self) -> bool {
        self.truncated
    }

    fn finish(self) -> String {
        normalize_text(&self.out)
    }
}

pub(crate) fn normalize_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut blank_run = 0usize;
    for line in raw.split('\n') {
        let mut cleaned = String::with_capacity(line.len());
        let mut previous_space = false;
        for ch in line.chars() {
            let ch = match ch {
                '\u{00A0}' | '\u{2007}' | '\u{202F}' => ' ',
                '\u{00AD}' | '\u{200B}' | '\u{FEFF}' => continue,
                '\t' => '\t',
                c if c.is_control() => continue,
                c => c,
            };
            if ch == ' ' {
                if previous_space {
                    continue;
                }
                previous_space = true;
            } else {
                previous_space = false;
            }
            cleaned.push(ch);
        }
        let cleaned = cleaned.trim_end();
        if cleaned.trim().is_empty() {
            blank_run += 1;
            continue;
        }
        if !out.is_empty() && blank_run > 0 {
            out.push('\n');
        }
        blank_run = 0;
        out.push_str(cleaned);
        out.push('\n');
    }
    out
}

fn read_u16(bytes: &[u8], at: usize) -> Option<u16> {
    bytes.get(at..at + 2).map(|b| u16::from_le_bytes([b[0], b[1]]))
}

fn read_u32(bytes: &[u8], at: usize) -> Option<u32> {
    bytes.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

fn zip_entry(bytes: &[u8], wanted: &str) -> Result<Option<Vec<u8>>, String> {
    const END_OF_DIRECTORY: u32 = 0x0605_4b50;
    const DIRECTORY_ENTRY: u32 = 0x0201_4b50;
    const LOCAL_HEADER: u32 = 0x0403_4b50;
    let invalid = || "This file is not a valid document container.".to_string();

    if bytes.len() < 22 {
        return Err(invalid());
    }
    let search_from = bytes.len().saturating_sub(22 + u16::MAX as usize);
    let end = (search_from..=bytes.len() - 22)
        .rev()
        .find(|&at| read_u32(bytes, at) == Some(END_OF_DIRECTORY))
        .ok_or_else(invalid)?;
    let entries = read_u16(bytes, end + 10).ok_or_else(invalid)?;
    let directory = read_u32(bytes, end + 16).ok_or_else(invalid)?;
    if directory == u32::MAX {
        return Err("ZIP64 documents are not supported.".to_string());
    }

    let mut at = directory as usize;
    for _ in 0..entries {
        if read_u32(bytes, at) != Some(DIRECTORY_ENTRY) {
            return Err(invalid());
        }
        let flags = read_u16(bytes, at + 8).ok_or_else(invalid)?;
        let method = read_u16(bytes, at + 10).ok_or_else(invalid)?;
        let compressed = read_u32(bytes, at + 20).ok_or_else(invalid)? as usize;
        let uncompressed = read_u32(bytes, at + 24).ok_or_else(invalid)? as usize;
        let name_len = read_u16(bytes, at + 28).ok_or_else(invalid)? as usize;
        let extra_len = read_u16(bytes, at + 30).ok_or_else(invalid)? as usize;
        let comment_len = read_u16(bytes, at + 32).ok_or_else(invalid)? as usize;
        let local = read_u32(bytes, at + 42).ok_or_else(invalid)? as usize;
        let name = bytes.get(at + 46..at + 46 + name_len).ok_or_else(invalid)?;

        if name == wanted.as_bytes() {
            if flags & 1 != 0 {
                return Err("This document is password protected.".to_string());
            }
            if read_u32(bytes, local) != Some(LOCAL_HEADER) {
                return Err(invalid());
            }
            let local_name = read_u16(bytes, local + 26).ok_or_else(invalid)? as usize;
            let local_extra = read_u16(bytes, local + 28).ok_or_else(invalid)? as usize;
            let start = local + 30 + local_name + local_extra;
            let data = bytes.get(start..start + compressed).ok_or_else(invalid)?;
            return match method {
                0 if data.len() <= MAX_INFLATED_BYTES => Ok(Some(data.to_vec())),
                0 => Err("The document text is too large to show.".to_string()),
                8 => inflate_raw(data, uncompressed).map(Some),
                other => Err(format!("Unsupported compression method {other} in this document.")),
            };
        }
        at += 46 + name_len + extra_len + comment_len;
    }
    Ok(None)
}

fn inflate_raw(data: &[u8], size_hint: usize) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(size_hint.min(MAX_INFLATED_BYTES));
    flate2::read::DeflateDecoder::new(data)
        .take(MAX_INFLATED_BYTES as u64 + 1)
        .read_to_end(&mut out)
        .map_err(|error| format!("The document could not be decompressed: {error}"))?;
    if out.len() > MAX_INFLATED_BYTES {
        return Err("The document text is too large to show.".to_string());
    }
    Ok(out)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum XmlDialect {
    Word,
    OpenDocument,
}

#[derive(Default)]
struct XmlState {
    skip_depth: u32,
    text_depth: u32,
}

impl XmlState {
    fn collects_text(&self) -> bool {
        self.skip_depth == 0 && self.text_depth > 0
    }

    fn start(&mut self, name: &[u8], attributes: &[u8], empty: bool, dialect: XmlDialect, sink: &mut TextSink) {
        if self.skip_depth > 0 {
            if !empty {
                self.skip_depth += 1;
            }
            return;
        }
        match dialect {
            XmlDialect::Word => match name {
                b"mc:Fallback" | b"w:pPr" | b"w:rPr" | b"w:sectPr" | b"w:del" | b"w:moveFrom" | b"w:tblPr"
                | b"w:tcPr" | b"w:trPr" | b"w:tblGrid" => {
                    if !empty {
                        self.skip_depth = 1;
                    }
                }
                b"w:t" if !empty => self.text_depth += 1,
                b"w:tab" | b"w:ptab" => sink.push('\t'),
                b"w:br" | b"w:cr" => sink.newline(),
                b"w:noBreakHyphen" => sink.push('-'),
                _ => {}
            },
            XmlDialect::OpenDocument => match name {
                b"office:annotation" | b"text:tracked-changes" | b"svg:desc" | b"svg:title"
                | b"office:automatic-styles" | b"office:font-face-decls" => {
                    if !empty {
                        self.skip_depth = 1;
                    }
                }
                b"text:p" | b"text:h" => {
                    if empty {
                        sink.newline();
                    } else {
                        self.text_depth += 1;
                    }
                }
                b"text:s" if self.text_depth > 0 => {
                    let count = attribute(attributes, b"text:c")
                        .and_then(|value| value.parse::<usize>().ok())
                        .unwrap_or(1)
                        .clamp(1, 64);
                    for _ in 0..count {
                        sink.push(' ');
                    }
                }
                b"text:tab" if self.text_depth > 0 => sink.push('\t'),
                b"text:line-break" if self.text_depth > 0 => sink.newline(),
                _ => {}
            },
        }
    }

    fn end(&mut self, name: &[u8], dialect: XmlDialect, sink: &mut TextSink) {
        if self.skip_depth > 0 {
            self.skip_depth -= 1;
            return;
        }
        match (dialect, name) {
            (XmlDialect::Word, b"w:t") => self.text_depth = self.text_depth.saturating_sub(1),
            (XmlDialect::Word, b"w:p") => sink.newline(),
            (XmlDialect::OpenDocument, b"text:p" | b"text:h") => {
                self.text_depth = self.text_depth.saturating_sub(1);
                sink.newline();
            }
            _ => {}
        }
    }
}

fn find(haystack: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    haystack
        .get(from..)?
        .windows(needle.len())
        .position(|window| window == needle)
        .map(|position| from + position)
}

fn attribute<'a>(attributes: &'a [u8], name: &[u8]) -> Option<Cow<'a, str>> {
    let mut at = 0;
    while let Some(found) = find(attributes, at, name) {
        let before_ok = found == 0 || attributes[found - 1].is_ascii_whitespace();
        let mut cursor = found + name.len();
        while attributes.get(cursor).is_some_and(u8::is_ascii_whitespace) {
            cursor += 1;
        }
        if before_ok && attributes.get(cursor) == Some(&b'=') {
            cursor += 1;
            while attributes.get(cursor).is_some_and(u8::is_ascii_whitespace) {
                cursor += 1;
            }
            let quote = *attributes.get(cursor)?;
            if quote == b'"' || quote == b'\'' {
                let end = attributes[cursor + 1..].iter().position(|&b| b == quote)?;
                return Some(decode_entities(&attributes[cursor + 1..cursor + 1 + end]));
            }
        }
        at = found + name.len();
    }
    None
}

fn xml_text(xml: &[u8], dialect: XmlDialect, sink: &mut TextSink) {
    let mut state = XmlState::default();
    let mut at = 0;
    while at < xml.len() && !sink.is_full() {
        if xml[at] != b'<' {
            let end = xml[at..].iter().position(|&b| b == b'<').map_or(xml.len(), |p| at + p);
            if state.collects_text() {
                push_xml_text(&decode_entities(&xml[at..end]), dialect, sink);
            }
            at = end;
            continue;
        }
        let rest = &xml[at..];
        if rest.starts_with(b"<!--") {
            at = find(xml, at + 4, b"-->").map_or(xml.len(), |p| p + 3);
            continue;
        }
        if rest.starts_with(b"<![CDATA[") {
            let end = find(xml, at + 9, b"]]>").unwrap_or(xml.len());
            if state.collects_text() {
                push_xml_text(&String::from_utf8_lossy(&xml[at + 9..end]), dialect, sink);
            }
            at = end.saturating_add(3);
            continue;
        }
        if rest.starts_with(b"<?") || rest.starts_with(b"<!") {
            at = find(xml, at, b">").map_or(xml.len(), |p| p + 1);
            continue;
        }

        let closing = rest.get(1) == Some(&b'/');
        let name_start = at + if closing { 2 } else { 1 };
        let mut name_end = name_start;
        while name_end < xml.len() && !matches!(xml[name_end], b' ' | b'\t' | b'\r' | b'\n' | b'>' | b'/') {
            name_end += 1;
        }
        let mut tag_end = name_end;
        let mut quote = 0u8;
        while tag_end < xml.len() {
            let byte = xml[tag_end];
            if quote != 0 {
                if byte == quote {
                    quote = 0;
                }
            } else if byte == b'"' || byte == b'\'' {
                quote = byte;
            } else if byte == b'>' {
                break;
            }
            tag_end += 1;
        }
        let name = &xml[name_start..name_end];
        if closing {
            state.end(name, dialect, sink);
        } else {
            let empty = tag_end > name_end && xml.get(tag_end - 1) == Some(&b'/');
            let attributes = &xml[name_end..tag_end.min(xml.len())];
            state.start(name, attributes, empty, dialect, sink);
        }
        at = tag_end + 1;
    }
}

fn push_xml_text(text: &str, dialect: XmlDialect, sink: &mut TextSink) {
    match dialect {
        XmlDialect::Word => sink.push_str(text),
        XmlDialect::OpenDocument => {
            if text.contains(['\n', '\r', '\t']) {
                sink.push_str(&text.replace(['\n', '\r', '\t'], " "));
            } else {
                sink.push_str(text);
            }
        }
    }
}

fn decode_entities(raw: &[u8]) -> Cow<'_, str> {
    let text = String::from_utf8_lossy(raw);
    if !text.contains('&') {
        return text;
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text.as_ref();
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let Some(end) = after.find(';').filter(|&end| end <= 10) else {
            out.push('&');
            rest = after;
            continue;
        };
        let entity = &after[..end];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ => entity
                .strip_prefix("#x")
                .or_else(|| entity.strip_prefix("#X"))
                .and_then(|hex| u32::from_str_radix(hex, 16).ok())
                .or_else(|| entity.strip_prefix('#').and_then(|dec| dec.parse::<u32>().ok()))
                .and_then(char::from_u32),
        };
        match decoded {
            Some(ch) => {
                out.push(ch);
                rest = &after[end + 1..];
            }
            None => {
                out.push('&');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    Cow::Owned(out)
}

#[cfg(test)]
#[path = "../../../../tests/rust/unit/services/document_text_tests.rs"]
mod tests;
