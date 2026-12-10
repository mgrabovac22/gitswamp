use super::TextSink;

const MAX_GROUP_DEPTH: usize = 512;

const SKIPPED_DESTINATIONS: &[&[u8]] = &[
    b"fonttbl", b"colortbl", b"stylesheet", b"info", b"pict", b"object", b"header", b"headerl",
    b"headerr", b"headerf", b"footer", b"footerl", b"footerr", b"footerf", b"footnote", b"fldinst",
    b"themedata", b"colorschememapping", b"datastore", b"latentstyles", b"listtable",
    b"listoverridetable", b"rsidtbl", b"generator", b"xmlnstbl", b"filetbl", b"revtbl", b"pgdsctbl",
    b"pntxta", b"pntxtb", b"userprops", b"docvar", b"ftnsep", b"ftnsepc", b"aftnsep", b"aftnsepc",
    b"bkmkstart", b"bkmkend", b"nonshppict", b"shpinst", b"mmathPr", b"wgrffmtfilter", b"pgptbl",
];

#[derive(Clone, Copy)]
struct Group {
    skip: bool,
    unicode_skip: usize,
}

pub(super) fn extract(bytes: &[u8], sink: &mut TextSink) -> Result<(), String> {
    if !bytes.starts_with(b"{\\rtf") {
        return Err("This file is not a valid RTF document.".to_string());
    }
    let mut stack: Vec<Group> = Vec::with_capacity(32);
    let mut group = Group { skip: false, unicode_skip: 1 };
    let mut code_page = 1252u16;
    let mut pending_fallback = 0usize;
    let mut high_surrogate: Option<u16> = None;
    let mut at = 0usize;

    while at < bytes.len() && !sink.is_full() {
        let byte = bytes[at];
        match byte {
            b'{' => {
                if stack.len() >= MAX_GROUP_DEPTH {
                    return Err("This RTF document is nested too deeply.".to_string());
                }
                stack.push(group);
                pending_fallback = 0;
                at += 1;
            }
            b'}' => {
                group = stack.pop().unwrap_or(group);
                pending_fallback = 0;
                at += 1;
            }
            b'\r' | b'\n' => at += 1,
            b'\\' => {
                let Some(&next) = bytes.get(at + 1) else { break };
                if next.is_ascii_alphabetic() {
                    let word_start = at + 1;
                    let mut cursor = word_start;
                    while cursor < bytes.len() && bytes[cursor].is_ascii_alphabetic() && cursor - word_start < 32 {
                        cursor += 1;
                    }
                    let word = &bytes[word_start..cursor];
                    let number_start = cursor;
                    if bytes.get(cursor) == Some(&b'-') {
                        cursor += 1;
                    }
                    while cursor < bytes.len() && bytes[cursor].is_ascii_digit() && cursor - number_start < 11 {
                        cursor += 1;
                    }
                    let parameter = std::str::from_utf8(&bytes[number_start..cursor])
                        .ok()
                        .and_then(|value| value.parse::<i64>().ok());
                    if bytes.get(cursor) == Some(&b' ') {
                        cursor += 1;
                    }
                    at = cursor;

                    if word == b"bin" {
                        at = at.saturating_add(parameter.unwrap_or(0).max(0) as usize);
                        continue;
                    }
                    if SKIPPED_DESTINATIONS.contains(&word) {
                        group.skip = true;
                        continue;
                    }
                    match word {
                        b"ansicpg" => code_page = parameter.and_then(|v| u16::try_from(v).ok()).unwrap_or(1252),
                        b"uc" => group.unicode_skip = parameter.unwrap_or(1).clamp(0, 8) as usize,
                        b"u" if !group.skip => {
                            let value = parameter.unwrap_or(0);
                            let unit = if value < 0 { (value + 65_536) as u16 } else { value as u16 };
                            push_utf16(unit, &mut high_surrogate, sink);
                            pending_fallback = group.unicode_skip;
                        }
                        _ if group.skip => {}
                        b"par" | b"sect" | b"page" | b"line" | b"row" => sink.newline(),
                        b"tab" | b"cell" => sink.push('\t'),
                        b"emdash" => sink.push('\u{2014}'),
                        b"endash" => sink.push('\u{2013}'),
                        b"bullet" => sink.push('\u{2022}'),
                        b"lquote" => sink.push('\u{2018}'),
                        b"rquote" => sink.push('\u{2019}'),
                        b"ldblquote" => sink.push('\u{201C}'),
                        b"rdblquote" => sink.push('\u{201D}'),
                        b"emspace" | b"enspace" | b"qmspace" => sink.push(' '),
                        _ => {}
                    }
                    continue;
                }

                at += 2;
                match next {
                    b'*' => group.skip = true,
                    b'\'' => {
                        let hex = bytes.get(at..at + 2).and_then(|pair| std::str::from_utf8(pair).ok());
                        let value = hex.and_then(|pair| u8::from_str_radix(pair, 16).ok());
                        at += 2;
                        if let Some(value) = value {
                            if pending_fallback > 0 {
                                pending_fallback -= 1;
                            } else if !group.skip {
                                sink.push(decode_code_page(value, code_page));
                            }
                        }
                    }
                    b'\r' | b'\n' if !group.skip => sink.newline(),
                    b'~' if !group.skip => sink.push('\u{00A0}'),
                    b'_' if !group.skip => sink.push('-'),
                    b'\\' | b'{' | b'}' => {
                        if pending_fallback > 0 {
                            pending_fallback -= 1;
                        } else if !group.skip {
                            sink.push(next as char);
                        }
                    }
                    _ => {}
                }
            }
            _ => {
                at += 1;
                if pending_fallback > 0 {
                    pending_fallback -= 1;
                } else if !group.skip {
                    sink.push(decode_code_page(byte, code_page));
                }
            }
        }
    }
    Ok(())
}

fn push_utf16(unit: u16, high_surrogate: &mut Option<u16>, sink: &mut TextSink) {
    if (0xD800..0xDC00).contains(&unit) {
        *high_surrogate = Some(unit);
        return;
    }
    if let Some(high) = high_surrogate.take() {
        if (0xDC00..0xE000).contains(&unit) {
            if let Some(ch) = char::decode_utf16([high, unit]).next().and_then(Result::ok) {
                sink.push(ch);
            }
            return;
        }
    }
    if let Some(ch) = char::from_u32(u32::from(unit)) {
        sink.push(ch);
    }
}

pub(crate) fn decode_code_page(byte: u8, code_page: u16) -> char {
    if byte < 0x80 {
        return byte as char;
    }
    let table: &[char; 128] = match code_page {
        1250 => &CP1250_HIGH,
        _ => &CP1252_HIGH,
    };
    table[(byte - 0x80) as usize]
}

const UNDEFINED: char = '\u{FFFD}';

pub(crate) const CP1252_HIGH: [char; 128] = {
    let mut table = ['\0'; 128];
    let specials: [char; 32] = [
        '€', UNDEFINED, '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', UNDEFINED, 'Ž', UNDEFINED,
        UNDEFINED, '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', UNDEFINED, 'ž', 'Ÿ',
    ];
    let mut index = 0;
    while index < 128 {
        table[index] = if index < 32 {
            specials[index]
        } else {
            match char::from_u32(0x80 + index as u32) {
                Some(ch) => ch,
                None => UNDEFINED,
            }
        };
        index += 1;
    }
    table
};

const CP1250_HIGH: [char; 128] = [
    '€', UNDEFINED, '‚', UNDEFINED, '„', '…', '†', '‡', UNDEFINED, '‰', 'Š', '‹', 'Ś', 'Ť', 'Ž', 'Ź',
    UNDEFINED, '‘', '’', '“', '”', '•', '–', '—', UNDEFINED, '™', 'š', '›', 'ś', 'ť', 'ž', 'ź',
    '\u{00A0}', 'ˇ', '˘', 'Ł', '¤', 'Ą', '¦', '§', '¨', '©', 'Ş', '«', '¬', '\u{00AD}', '®', 'Ż',
    '°', '±', '˛', 'ł', '´', 'µ', '¶', '·', '¸', 'ą', 'ş', '»', 'Ľ', '˝', 'ľ', 'ż',
    'Ŕ', 'Á', 'Â', 'Ă', 'Ä', 'Ĺ', 'Ć', 'Ç', 'Č', 'É', 'Ę', 'Ë', 'Ě', 'Í', 'Î', 'Ď',
    'Đ', 'Ń', 'Ň', 'Ó', 'Ô', 'Ő', 'Ö', '×', 'Ř', 'Ů', 'Ú', 'Ű', 'Ü', 'Ý', 'Ţ', 'ß',
    'ŕ', 'á', 'â', 'ă', 'ä', 'ĺ', 'ć', 'ç', 'č', 'é', 'ę', 'ë', 'ě', 'í', 'î', 'ď',
    'đ', 'ń', 'ň', 'ó', 'ô', 'ő', 'ö', '÷', 'ř', 'ů', 'ú', 'ű', 'ü', 'ý', 'ţ', '˙',
];
