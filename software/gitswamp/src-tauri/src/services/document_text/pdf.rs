use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use lopdf::content::Content;
use lopdf::{Dictionary, Document, Encoding, LoadOptions, Object, ObjectId};

use super::TextSink;

const MAX_PAGES: usize = 3000;
const MAX_STREAM_BYTES: usize = 32 * 1024 * 1024;
const MAX_FORM_DEPTH: usize = 4;
const MAX_WIDTH_ENTRIES: usize = 65_536;
const FALLBACK_GLYPH_WIDTH: f32 = 500.0;

pub(super) fn extract(bytes: &[u8], sink: &mut TextSink) -> Result<u32, String> {
    let options = LoadOptions { max_decompressed_size: Some(MAX_STREAM_BYTES), ..LoadOptions::default() };
    let document = Document::load_mem_with_options(bytes, options)
        .map_err(|error| format!("This PDF could not be read: {error}"))?;
    if document.is_encrypted() && !document.was_encrypted() {
        return Err("This PDF is password protected.".to_string());
    }

    let pages = document.get_pages();
    let mut fonts = FontCache::default();
    for (index, page_id) in pages.values().take(MAX_PAGES).enumerate() {
        if sink.is_full() {
            break;
        }
        if index > 0 && !sink.at_line_start() {
            sink.newline();
        }
        let Ok(content) = document.get_page_content_with_limit(*page_id, MAX_STREAM_BYTES) else {
            continue;
        };
        let resources = page_resources(&document, *page_id);
        let mut walker = TextWalker::new(&document, sink, &mut fonts);
        walker.run(&content, &resources, 0, &mut HashSet::new());
    }
    Ok(pages.len() as u32)
}

type Resources<'a> = Vec<&'a Dictionary>;

fn page_resources(document: &Document, page_id: ObjectId) -> Resources<'_> {
    let mut resources = Vec::new();
    if let Ok((direct, ids)) = document.get_page_resources(page_id) {
        resources.extend(direct);
        resources.extend(ids.into_iter().filter_map(|id| document.get_dictionary(id).ok()));
    }
    resources
}

fn resolve<'a>(document: &'a Document, object: &'a Object) -> Option<&'a Object> {
    document.dereference(object).ok().map(|(_, object)| object)
}

fn lookup_resource<'a>(
    document: &'a Document,
    resources: &Resources<'a>,
    category: &[u8],
    name: &[u8],
) -> Option<(Option<ObjectId>, &'a Object)> {
    resources.iter().copied().find_map(|dictionary: &'a Dictionary| {
        let group = resolve(document, dictionary.get(category).ok()?)?.as_dict().ok()?;
        let entry = group.get(name).ok()?;
        let id = entry.as_reference().ok();
        Some((id, resolve(document, entry)?))
    })
}

fn number(object: &Object) -> Option<f32> {
    match object {
        Object::Integer(value) => Some(*value as f32),
        Object::Real(value) => Some(*value as f32),
        _ => None,
    }
}

enum Widths {
    Simple { first: u32, widths: Vec<f32>, missing: f32 },
    Composite { default: f32, widths: HashMap<u32, f32> },
    Unknown,
}

struct FontInfo<'a> {
    encoding: Option<Encoding<'a>>,
    two_byte: bool,
    widths: Widths,
    width_scale: f32,
}

impl FontInfo<'_> {
    fn load<'a>(document: &'a Document, font: &'a Dictionary) -> FontInfo<'a> {
        let subtype = font.get(b"Subtype").and_then(Object::as_name).unwrap_or(b"");
        let two_byte = subtype == b"Type0";
        let encoding = font.get_font_encoding_with_limit(document, MAX_STREAM_BYTES).ok();
        let widths = if two_byte { composite_widths(document, font) } else { simple_widths(document, font) };
        let width_scale = if subtype == b"Type3" {
            font.get(b"FontMatrix")
                .ok()
                .and_then(|matrix| resolve(document, matrix))
                .and_then(|matrix| matrix.as_array().ok())
                .and_then(|matrix| matrix.first())
                .and_then(number)
                .map(|scale| scale * 1000.0)
                .filter(|scale| scale.is_finite() && *scale > 0.0)
                .unwrap_or(1.0)
        } else {
            1.0
        };
        FontInfo { encoding, two_byte, widths, width_scale }
    }

    fn decode(&self, bytes: &[u8], out: &mut String) {
        if let Some(encoding) = &self.encoding {
            if encoding.write_to_string(bytes, out).is_ok() {
                return;
            }
        }
        if !self.two_byte {
            out.extend(bytes.iter().map(|&byte| super::rtf::decode_code_page(byte, 1252)));
        }
    }

    fn knows_widths(&self) -> bool {
        !matches!(self.widths, Widths::Unknown)
    }

    fn width(&self, code: u32) -> f32 {
        let width = match &self.widths {
            Widths::Simple { first, widths, missing } => code
                .checked_sub(*first)
                .and_then(|index| widths.get(index as usize).copied())
                .unwrap_or(*missing),
            Widths::Composite { default, widths } => widths.get(&code).copied().unwrap_or(*default),
            Widths::Unknown => FALLBACK_GLYPH_WIDTH,
        };
        width * self.width_scale
    }
}

fn simple_widths(document: &Document, font: &Dictionary) -> Widths {
    let first = font.get(b"FirstChar").ok().and_then(number);
    let widths = font
        .get(b"Widths")
        .ok()
        .and_then(|widths| resolve(document, widths))
        .and_then(|widths| widths.as_array().ok());
    let missing = font
        .get(b"FontDescriptor")
        .ok()
        .and_then(|descriptor| resolve(document, descriptor))
        .and_then(|descriptor| descriptor.as_dict().ok())
        .and_then(|descriptor| descriptor.get(b"MissingWidth").ok())
        .and_then(number)
        .filter(|width| *width > 0.0)
        .unwrap_or(FALLBACK_GLYPH_WIDTH);
    match (first, widths) {
        (Some(first), Some(widths)) if first >= 0.0 => Widths::Simple {
            first: first as u32,
            widths: widths
                .iter()
                .take(256)
                .map(|width| resolve(document, width).and_then(number).unwrap_or(missing))
                .collect(),
            missing,
        },
        _ => Widths::Unknown,
    }
}

fn composite_widths(document: &Document, font: &Dictionary) -> Widths {
    let Some(descendant) = font
        .get(b"DescendantFonts")
        .ok()
        .and_then(|fonts| resolve(document, fonts))
        .and_then(|fonts| fonts.as_array().ok())
        .and_then(|fonts| fonts.first())
        .and_then(|descendant| resolve(document, descendant))
        .and_then(|descendant| descendant.as_dict().ok())
    else {
        return Widths::Unknown;
    };
    let default = descendant.get(b"DW").ok().and_then(number).unwrap_or(1000.0);
    let mut widths = HashMap::new();
    if let Some(entries) = descendant
        .get(b"W")
        .ok()
        .and_then(|entries| resolve(document, entries))
        .and_then(|entries| entries.as_array().ok())
    {
        let mut index = 0;
        while index + 1 < entries.len() && widths.len() < MAX_WIDTH_ENTRIES {
            let Some(start) = number(&entries[index]) else { break };
            let start = start.max(0.0) as u32;
            match resolve(document, &entries[index + 1]) {
                Some(Object::Array(list)) => {
                    for (offset, width) in list.iter().enumerate().take(MAX_WIDTH_ENTRIES) {
                        if let Some(width) = number(width) {
                            widths.insert(start + offset as u32, width);
                        }
                    }
                    index += 2;
                }
                Some(last) => {
                    let (Some(last), Some(width)) = (number(last), entries.get(index + 2).and_then(number)) else {
                        break;
                    };
                    let last = (last.max(0.0) as u32).min(start.saturating_add(MAX_WIDTH_ENTRIES as u32));
                    for code in start..=last {
                        widths.insert(code, width);
                    }
                    index += 3;
                }
                None => break,
            }
        }
    }
    Widths::Composite { default, widths }
}

#[derive(Default)]
struct FontCache<'a> {
    by_id: HashMap<ObjectId, Rc<FontInfo<'a>>>,
    by_address: HashMap<usize, Rc<FontInfo<'a>>>,
}

#[derive(Clone)]
struct TextState<'a> {
    font: Option<Rc<FontInfo<'a>>>,
    size: f32,
    char_spacing: f32,
    word_spacing: f32,
    horizontal_scale: f32,
    leading: f32,
}

impl Default for TextState<'_> {
    fn default() -> Self {
        Self { font: None, size: 0.0, char_spacing: 0.0, word_spacing: 0.0, horizontal_scale: 1.0, leading: 0.0 }
    }
}

#[derive(Clone, Copy)]
struct LastText {
    y: f32,
    end_x: f32,
    size: f32,
}

const IDENTITY: [f32; 6] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

struct TextWalker<'a, 's, 'c> {
    document: &'a Document,
    sink: &'s mut TextSink,
    fonts: &'c mut FontCache<'a>,
    matrix: [f32; 6],
    line_matrix: [f32; 6],
    state: TextState<'a>,
    saved: Vec<TextState<'a>>,
    last: Option<LastText>,
    decoded: String,
}

impl<'a, 's, 'c> TextWalker<'a, 's, 'c> {
    fn new(document: &'a Document, sink: &'s mut TextSink, fonts: &'c mut FontCache<'a>) -> Self {
        Self {
            document,
            sink,
            fonts,
            matrix: IDENTITY,
            line_matrix: IDENTITY,
            state: TextState::default(),
            saved: Vec::new(),
            last: None,
            decoded: String::new(),
        }
    }

    fn run(&mut self, content: &[u8], resources: &Resources<'a>, depth: usize, forms: &mut HashSet<ObjectId>) {
        let Ok(content) = Content::decode(content) else { return };
        for operation in &content.operations {
            if self.sink.is_full() {
                return;
            }
            let operands = &operation.operands;
            let float = |index: usize| operands.get(index).and_then(number).unwrap_or(0.0);
            match operation.operator.as_str() {
                "q" => {
                    if self.saved.len() < 64 {
                        self.saved.push(self.state.clone());
                    }
                }
                "Q" => {
                    if let Some(state) = self.saved.pop() {
                        self.state = state;
                    }
                }
                "BT" => {
                    self.matrix = IDENTITY;
                    self.line_matrix = IDENTITY;
                }
                "Tf" => {
                    self.state.size = float(1);
                    self.state.font = operands
                        .first()
                        .and_then(|name| name.as_name().ok())
                        .and_then(|name| self.font(resources, name));
                }
                "Tc" => self.state.char_spacing = float(0),
                "Tw" => self.state.word_spacing = float(0),
                "Tz" => self.state.horizontal_scale = float(0) / 100.0,
                "TL" => self.state.leading = float(0),
                "Td" => self.move_line(float(0), float(1)),
                "TD" => {
                    self.state.leading = -float(1);
                    self.move_line(float(0), float(1));
                }
                "Tm" if operands.len() >= 6 => {
                    let mut matrix = [0.0; 6];
                    for (index, value) in matrix.iter_mut().enumerate() {
                        *value = float(index);
                    }
                    self.matrix = matrix;
                    self.line_matrix = matrix;
                }
                "T*" => self.move_line(0.0, -self.state.leading),
                "Tj" => {
                    if let Some(Object::String(bytes, _)) = operands.first() {
                        self.show(bytes);
                    }
                }
                "'" => {
                    self.move_line(0.0, -self.state.leading);
                    if let Some(Object::String(bytes, _)) = operands.first() {
                        self.show(bytes);
                    }
                }
                "\"" => {
                    self.state.word_spacing = float(0);
                    self.state.char_spacing = float(1);
                    self.move_line(0.0, -self.state.leading);
                    if let Some(Object::String(bytes, _)) = operands.get(2) {
                        self.show(bytes);
                    }
                }
                "TJ" => {
                    let Some(Object::Array(items)) = operands.first() else { continue };
                    for item in items {
                        match item {
                            Object::String(bytes, _) => self.show(bytes),
                            other => {
                                if let Some(adjustment) = number(other) {
                                    let shift = -adjustment / 1000.0 * self.state.size * self.state.horizontal_scale;
                                    self.advance(shift);
                                    if -adjustment > 180.0 && self.last.is_some() {
                                        self.sink.space();
                                    }
                                }
                            }
                        }
                    }
                }
                "Do" if depth < MAX_FORM_DEPTH => {
                    if let Some(name) = operands.first().and_then(|name| name.as_name().ok()) {
                        self.form(resources, name, depth, forms);
                    }
                }
                _ => {}
            }
        }
    }

    fn font(&mut self, resources: &Resources<'a>, name: &[u8]) -> Option<Rc<FontInfo<'a>>> {
        let (id, object) = lookup_resource(self.document, resources, b"Font", name)?;
        let dictionary = object.as_dict().ok()?;
        if let Some(id) = id {
            if let Some(font) = self.fonts.by_id.get(&id) {
                return Some(Rc::clone(font));
            }
            let font = Rc::new(FontInfo::load(self.document, dictionary));
            self.fonts.by_id.insert(id, Rc::clone(&font));
            return Some(font);
        }
        let address = dictionary as *const Dictionary as usize;
        if let Some(font) = self.fonts.by_address.get(&address) {
            return Some(Rc::clone(font));
        }
        let font = Rc::new(FontInfo::load(self.document, dictionary));
        self.fonts.by_address.insert(address, Rc::clone(&font));
        Some(font)
    }

    fn form(&mut self, resources: &Resources<'a>, name: &[u8], depth: usize, forms: &mut HashSet<ObjectId>) {
        let Some((id, object)) = lookup_resource(self.document, resources, b"XObject", name) else { return };
        let Ok(stream) = object.as_stream() else { return };
        if stream.dict.get(b"Subtype").and_then(Object::as_name).ok() != Some(b"Form".as_slice()) {
            return;
        }
        if let Some(id) = id {
            if !forms.insert(id) {
                return;
            }
        }
        let Ok(content) = stream.decompressed_content_with_limit(MAX_STREAM_BYTES) else { return };
        let mut form_resources = Vec::with_capacity(resources.len() + 1);
        if let Some(own) = stream
            .dict
            .get(b"Resources")
            .ok()
            .and_then(|own| resolve(self.document, own))
            .and_then(|own| own.as_dict().ok())
        {
            form_resources.push(own);
        }
        form_resources.extend(resources.iter().copied());

        let outer = (self.matrix, self.line_matrix, self.state.clone(), self.last.take());
        if !self.sink.at_line_start() {
            self.sink.newline();
        }
        self.run(&content, &form_resources, depth + 1, forms);
        if !self.sink.at_line_start() {
            self.sink.newline();
        }
        (self.matrix, self.line_matrix, self.state, _) = outer;
        self.last = None;
        if let Some(id) = id {
            forms.remove(&id);
        }
    }

    fn move_line(&mut self, tx: f32, ty: f32) {
        let m = self.line_matrix;
        self.line_matrix = [m[0], m[1], m[2], m[3], tx * m[0] + ty * m[2] + m[4], tx * m[1] + ty * m[3] + m[5]];
        self.matrix = self.line_matrix;
    }

    fn advance(&mut self, distance: f32) {
        self.matrix[4] += distance * self.matrix[0];
        self.matrix[5] += distance * self.matrix[1];
    }

    fn show(&mut self, bytes: &[u8]) {
        let font = self.state.font.clone();
        let scale = self.matrix[0].hypot(self.matrix[1]).max(self.matrix[2].hypot(self.matrix[3]));
        let size = (self.state.size.abs() * scale).max(1.0);
        let (x, y) = (self.matrix[4], self.matrix[5]);
        let knows_widths = font.as_ref().is_some_and(|font| font.knows_widths());

        if let Some(last) = self.last {
            let tolerance = (last.size.min(size) * 0.5).max(1.0);
            if (y - last.y).abs() > tolerance {
                if !self.sink.at_line_start() {
                    self.sink.newline();
                }
            } else {
                let gap = x - last.end_x;
                let threshold = size * if knows_widths { 0.18 } else { 0.5 };
                if gap > threshold {
                    self.sink.space();
                }
            }
        }

        self.decoded.clear();
        match &font {
            Some(font) => font.decode(bytes, &mut self.decoded),
            None => self.decoded.extend(bytes.iter().map(|&byte| super::rtf::decode_code_page(byte, 1252))),
        }
        let text = std::mem::take(&mut self.decoded);
        self.sink.push_str(&text);
        self.decoded = text;

        let advance = self.text_width(font.as_deref(), bytes);
        self.advance(advance);
        self.last = Some(LastText { y, end_x: self.matrix[4], size });
    }

    fn text_width(&self, font: Option<&FontInfo<'a>>, bytes: &[u8]) -> f32 {
        let state = &self.state;
        let two_byte = font.is_some_and(|font| font.two_byte);
        let step = if two_byte { 2 } else { 1 };
        let mut total = 0.0;
        for chunk in bytes.chunks(step) {
            let code = chunk.iter().fold(0u32, |code, &byte| (code << 8) | u32::from(byte));
            let glyph = font.map_or(FALLBACK_GLYPH_WIDTH, |font| font.width(code));
            let mut width = glyph / 1000.0 * state.size + state.char_spacing;
            if !two_byte && code == 32 {
                width += state.word_spacing;
            }
            total += width;
        }
        total * state.horizontal_scale
    }
}
