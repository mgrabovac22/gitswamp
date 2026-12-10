use super::*;
use lopdf::content::{Content, Operation};
use lopdf::{dictionary, Document, Object, Stream, StringFormat};
use std::io::Write;

fn zip_with_flags(entries: &[(&str, &[u8], bool)], flags: u16) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data, deflate) in entries {
        let (method, payload) = if *deflate {
            let mut encoder = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
            encoder.write_all(data).unwrap();
            (8u16, encoder.finish().unwrap())
        } else {
            (0u16, data.to_vec())
        };
        let offset = out.len() as u32;
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&flags.to_le_bytes());
        out.extend_from_slice(&method.to_le_bytes());
        out.extend_from_slice(&[0; 8]);
        out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(&payload);

        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&flags.to_le_bytes());
        central.extend_from_slice(&method.to_le_bytes());
        central.extend_from_slice(&[0; 8]);
        central.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(name.len() as u16).to_le_bytes());
        central.extend_from_slice(&[0; 12]);
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name.as_bytes());
    }
    let directory_offset = out.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&[0; 4]);
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(central.len() as u32).to_le_bytes());
    out.extend_from_slice(&directory_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn zip(entries: &[(&str, &[u8], bool)]) -> Vec<u8> {
    zip_with_flags(entries, 0)
}

const WORD_XML: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Project </w:t></w:r><w:r><w:t xml:space="preserve">plan &amp; budget</w:t></w:r></w:p>
<w:p><w:r><w:t>Name</w:t><w:tab/><w:t>Čaša &#x2013; &#8364;</w:t><w:br/><w:t>Second line</w:t></w:r></w:p>
<w:p><w:del w:id="1"><w:r><w:delText>removed words</w:delText></w:r></w:del><w:ins w:id="2"><w:r><w:t>inserted</w:t></w:r></w:ins><w:r><w:noBreakHyphen/><w:t>tail</w:t></w:r></w:p>
<w:p/>
<!-- a comment <w:t>hidden</w:t> -->
<w:p><mc:AlternateContent><mc:Choice><w:r><w:t>Choice text</w:t></w:r></mc:Choice><mc:Fallback><w:r><w:t>Fallback text</w:t></w:r></mc:Fallback></mc:AlternateContent></w:p>
<w:sectPr><w:pgSz w:w="11906"/></w:sectPr>
</w:body></w:document>"#;

#[test]
fn document_kind_is_taken_from_the_file_extension() {
    assert_eq!(DocumentKind::from_path("docs/Report.PDF"), Some(DocumentKind::Pdf));
    assert_eq!(DocumentKind::from_path("a\\b\\letter.docx"), Some(DocumentKind::Word));
    assert_eq!(DocumentKind::from_path("macro.docm"), Some(DocumentKind::Word));
    assert_eq!(DocumentKind::from_path("template.dotx"), Some(DocumentKind::Word));
    assert_eq!(DocumentKind::from_path("notes.odt"), Some(DocumentKind::OpenDocument));
    assert_eq!(DocumentKind::from_path("legacy.rtf"), Some(DocumentKind::Rtf));
    assert_eq!(DocumentKind::from_path("image.png"), None);
    assert_eq!(DocumentKind::from_path("README"), None);
    assert_eq!(DocumentKind::from_path("folder.pdf/file"), None);
    assert_eq!(DocumentKind::Pdf.label(), "PDF");
    assert_eq!(DocumentKind::Word.label(), "Word");
    assert_eq!(DocumentKind::OpenDocument.label(), "OpenDocument");
    assert_eq!(DocumentKind::Rtf.label(), "RTF");
}

#[test]
fn word_documents_keep_paragraph_text_and_skip_markup() {
    let bytes = zip(&[
        ("[Content_Types].xml", b"<Types/>", false),
        ("word/document.xml", WORD_XML.as_bytes(), true),
    ]);
    let extracted = extract_text(DocumentKind::Word, &bytes).unwrap();
    assert_eq!(
        extracted.text,
        "Project plan & budget\nName\tČaša – €\nSecond line\ninserted-tail\nChoice text\n"
    );
    assert!(!extracted.truncated);
    assert_eq!(extracted.pages, None);
}

#[test]
fn word_documents_read_stored_entries_and_report_bad_containers() {
    let stored = zip(&[("word/document.xml", b"<w:p><w:r><w:t>Stored</w:t></w:r></w:p>", false)]);
    assert_eq!(extract_text(DocumentKind::Word, &stored).unwrap().text, "Stored\n");

    let missing = zip(&[("word/other.xml", b"<w:t>x</w:t>", false)]);
    assert!(extract_text(DocumentKind::Word, &missing).unwrap_err().contains("word/document.xml"));

    let protected = zip_with_flags(&[("word/document.xml", b"<w:t>x</w:t>", false)], 1);
    assert_eq!(extract_text(DocumentKind::Word, &protected).unwrap_err(), "This document is password protected.");

    assert_eq!(
        extract_text(DocumentKind::Word, b"definitely not a zip file at all").unwrap_err(),
        "This file is not a valid document container."
    );
    assert!(extract_text(DocumentKind::Word, b"tiny").is_err());
}

#[test]
fn opendocument_text_handles_spaces_tabs_breaks_and_skips_annotations() {
    let xml = r#"<office:document-content><office:automatic-styles><style:style style:name="P1">ignored</style:style></office:automatic-styles><office:body><office:text><text:h text:outline-level="1">Heading</text:h><text:p>One<text:s text:c="3"/>two<text:tab/>three<text:line-break/>four</text:p><text:p>Note<office:annotation><text:p>comment</text:p></office:annotation> done &lt;ok&gt;
continued</text:p><text:p><![CDATA[raw & text]]></text:p><text:p/></office:text></office:body></office:document-content>"#;
    let bytes = zip(&[("mimetype", b"application/vnd.oasis.opendocument.text", false), ("content.xml", xml.as_bytes(), true)]);
    let extracted = extract_text(DocumentKind::OpenDocument, &bytes).unwrap();
    assert_eq!(extracted.text, "Heading\nOne two\tthree\nfour\nNote done <ok> continued\nraw & text\n");

    let missing = zip(&[("mimetype", b"x", false)]);
    assert!(extract_text(DocumentKind::OpenDocument, &missing).unwrap_err().contains("content.xml"));
}

#[test]
fn rtf_text_drops_tables_and_decodes_escapes() {
    let rtf = b"{\\rtf1\\ansi\\ansicpg1250\\deff0{\\fonttbl{\\f0 Calibri;}}{\\colortbl;\\red0\\green0\\blue0;}{\\*\\generator Writer;}\\pard Hello \\b world\\b0\\par\r\nSecond\\tab line \\u268?a\\'9aa \\'e8\\par\r\n{\\info{\\title Hidden}}Braces \\{ok\\} \\emdash done\\line next\\par\r\n{\\pict\\pngblip 89504e47}\\bullet \\ldblquote q\\rdblquote \\uc0\\u-10179\\u-8704 \\bin3 abc end\\par}";
    let extracted = extract_text(DocumentKind::Rtf, rtf).unwrap();
    assert_eq!(
        extracted.text,
        "Hello world\nSecond\tline Čaša č\nBraces {ok} —done\nnext\n•“q”😀 end\n"
    );
    assert_eq!(
        extract_text(DocumentKind::Rtf, b"plain text").unwrap_err(),
        "This file is not a valid RTF document."
    );
    let deep = format!("{{\\rtf1 {}", "{".repeat(600));
    assert!(extract_text(DocumentKind::Rtf, deep.as_bytes()).unwrap_err().contains("nested"));
}

#[test]
fn rtf_uses_western_code_page_by_default() {
    let extracted = extract_text(DocumentKind::Rtf, b"{\\rtf1 caf\\'e9 \\'80 \\'81\\par}").unwrap();
    assert_eq!(extracted.text, "café € \u{FFFD}\n");
}

#[test]
fn text_sink_stops_at_the_limit_without_splitting_characters() {
    let mut sink = TextSink::new(5);
    sink.push_str("ab");
    sink.push_str("čč");
    assert!(sink.is_full());
    sink.push_str("more");
    sink.newline();
    assert_eq!(sink.out, "abč");
    assert!(!sink.at_line_start());

    let mut sink = TextSink::new(100);
    assert!(sink.at_line_start());
    sink.space();
    sink.push_str("word");
    sink.space();
    sink.space();
    sink.push('x');
    assert_eq!(sink.out, "word x");
}

#[test]
fn normalize_text_trims_lines_and_collapses_blank_runs() {
    let raw = "\n\n  Title  \u{00A0}\r\n\n\n\nBody\u{00AD} text   here\u{0007}\t\n\n";
    assert_eq!(normalize_text(raw), " Title\n\nBody text here\n");
    assert_eq!(normalize_text(""), "");
    assert_eq!(normalize_text("\n \n\t\n"), "");
}

fn standard_font(document: &mut Document) -> lopdf::ObjectId {
    document.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
        "Encoding" => "WinAnsiEncoding",
    })
}

fn pdf_with_pages(build: impl FnOnce(&mut Document, lopdf::ObjectId) -> Vec<lopdf::ObjectId>) -> Vec<u8> {
    let mut document = Document::with_version("1.5");
    let pages_id = document.new_object_id();
    let kids = build(&mut document, pages_id);
    let count = kids.len() as i64;
    document.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => kids.into_iter().map(Object::Reference).collect::<Vec<_>>(),
            "Count" => count,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
        }),
    );
    let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    document.trailer.set("Root", catalog);
    document.compress();
    let mut bytes = Vec::new();
    document.save_to(&mut bytes).unwrap();
    bytes
}

fn page(document: &mut Document, parent: lopdf::ObjectId, resources: lopdf::Dictionary, operations: Vec<Operation>) -> lopdf::ObjectId {
    let content = Content { operations }.encode().unwrap();
    let content_id = document.add_object(Stream::new(dictionary! {}, content));
    document.add_object(dictionary! {
        "Type" => "Page",
        "Parent" => parent,
        "Contents" => content_id,
        "Resources" => resources,
    })
}

fn op(operator: &str, operands: Vec<Object>) -> Operation {
    Operation::new(operator, operands)
}

#[test]
fn pdf_text_follows_lines_word_gaps_and_pages() {
    let bytes = pdf_with_pages(|document, parent| {
        let font = standard_font(document);
        let resources = dictionary! { "Font" => dictionary! { "F1" => font } };
        let first = page(document, parent, resources.clone(), vec![
            op("BT", vec![]),
            op("Tf", vec!["F1".into(), 12.into()]),
            op("Td", vec![72.into(), 720.into()]),
            op("Tj", vec![Object::string_literal("Quarterly report")]),
            op("Td", vec![0.into(), (-14).into()]),
            op("TJ", vec![Object::Array(vec![
                Object::string_literal("Revenue"),
                (-400).into(),
                Object::string_literal("grew"),
                (-20).into(),
                Object::string_literal("!"),
            ])]),
            op("Td", vec![200.into(), 0.into()]),
            op("Tj", vec![Object::string_literal("12%")]),
            op("ET", vec![]),
            op("BT", vec![]),
            op("Tf", vec!["F1".into(), 12.into()]),
            op("Tm", vec![1.into(), 0.into(), 0.into(), 1.into(), 72.into(), 680.into()]),
            op("TL", vec![14.into()]),
            op("Tj", vec![Object::string_literal("Line a")]),
            op("T*", vec![]),
            op("Tj", vec![Object::string_literal("Line b")]),
            op("'", vec![Object::string_literal("Line c")]),
            op("\"", vec![0.into(), 0.into(), Object::string_literal("Line d")]),
            op("ET", vec![]),
        ]);
        let second = page(document, parent, resources, vec![
            op("q", vec![]),
            op("BT", vec![]),
            op("Tf", vec!["F1".into(), 10.into()]),
            op("Tc", vec![0.5.into()]),
            op("Tw", vec![1.into()]),
            op("Tz", vec![100.into()]),
            op("TD", vec![72.into(), 700.into()]),
            op("Tj", vec![Object::string_literal(b"Caf\xe9 \x80".to_vec())]),
            op("ET", vec![]),
            op("Q", vec![]),
        ]);
        vec![first, second]
    });

    let extracted = extract_text(DocumentKind::Pdf, &bytes).unwrap();
    assert_eq!(extracted.pages, Some(2));
    assert_eq!(
        extracted.text,
        "Quarterly report\nRevenue grew! 12%\nLine a\nLine b\nLine c\nLine d\nCafé €\n"
    );
}

#[test]
fn pdf_text_decodes_composite_fonts_through_to_unicode() {
    let cmap = b"/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Test def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n2 beginbfchar\n<0001> <010C>\n<0002> <0061>\nendbfchar\n1 beginbfrange\n<0003> <0004> <0161>\nendbfrange\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n".to_vec();
    let bytes = pdf_with_pages(|document, parent| {
        let to_unicode = document.add_object(Stream::new(dictionary! {}, cmap));
        let descendant = document.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "CIDFontType2",
            "BaseFont" => "Test",
            "CIDSystemInfo" => dictionary! { "Registry" => Object::string_literal("Adobe"), "Ordering" => Object::string_literal("Identity"), "Supplement" => 0 },
            "DW" => 1000,
            "W" => vec![1.into(), Object::Array(vec![600.into(), 500.into()]), 3.into(), 4.into(), 400.into()],
        });
        let font = document.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type0",
            "BaseFont" => "Test",
            "Encoding" => "Identity-H",
            "DescendantFonts" => vec![descendant.into()],
            "ToUnicode" => to_unicode,
        });
        let resources = dictionary! { "Font" => dictionary! { "F2" => font } };
        vec![page(document, parent, resources, vec![
            op("BT", vec![]),
            op("Tf", vec!["F2".into(), 10.into()]),
            op("Td", vec![50.into(), 500.into()]),
            op("Tj", vec![Object::String(vec![0, 1, 0, 2, 0, 3, 0, 2], StringFormat::Hexadecimal)]),
            op("Td", vec![40.into(), 0.into()]),
            op("Tj", vec![Object::String(vec![0, 4], StringFormat::Hexadecimal)]),
            op("ET", vec![]),
        ])]
    });
    assert_eq!(extract_text(DocumentKind::Pdf, &bytes).unwrap().text, "Čaša Ţ\n");
}

#[test]
fn pdf_text_includes_form_xobjects_and_inherited_resources() {
    let bytes = pdf_with_pages(|document, parent| {
        let font = standard_font(document);
        let form_content = Content {
            operations: vec![
                op("BT", vec![]),
                op("Tf", vec!["F1".into(), 9.into()]),
                op("Td", vec![10.into(), 10.into()]),
                op("Tj", vec![Object::string_literal("Footer text")]),
                op("ET", vec![]),
                op("Do", vec!["Self".into()]),
            ],
        }
        .encode()
        .unwrap();
        let form_id = document.new_object_id();
        let form = Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Form",
                "BBox" => vec![0.into(), 0.into(), 100.into(), 20.into()],
                "Resources" => dictionary! { "XObject" => dictionary! { "Self" => form_id } },
            },
            form_content,
        );
        document.objects.insert(form_id, Object::Stream(form));
        let image = document.add_object(Stream::new(
            dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 1, "Height" => 1 },
            vec![0],
        ));
        let resources = dictionary! {
            "Font" => dictionary! { "F1" => font },
            "XObject" => dictionary! { "Fm1" => form_id, "Im1" => image },
        };
        vec![page(document, parent, resources, vec![
            op("BT", vec![]),
            op("Tf", vec!["F1".into(), 12.into()]),
            op("Td", vec![72.into(), 700.into()]),
            op("Tj", vec![Object::string_literal("Body")]),
            op("ET", vec![]),
            op("Do", vec!["Im1".into()]),
            op("Do", vec!["Missing".into()]),
            op("Do", vec!["Fm1".into()]),
        ])]
    });
    assert_eq!(extract_text(DocumentKind::Pdf, &bytes).unwrap().text, "Body\nFooter text\n");
}

#[test]
fn pdf_text_survives_fonts_without_metrics_and_reports_unreadable_files() {
    let bytes = pdf_with_pages(|document, parent| {
        let bare_font = document.add_object(dictionary! { "Type" => "Font", "Subtype" => "TrueType", "BaseFont" => "Bare" });
        let widths_font = document.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type3",
            "FontMatrix" => vec![0.001.into(), 0.into(), 0.into(), 0.001.into(), 0.into(), 0.into()],
            "FirstChar" => 65,
            "Widths" => vec![500.into(), 500.into()],
            "FontDescriptor" => dictionary! { "MissingWidth" => 250 },
        });
        let resources = dictionary! { "Font" => dictionary! { "Bare" => bare_font, "T3" => widths_font } };
        vec![page(document, parent, resources, vec![
            op("BT", vec![]),
            op("Tj", vec![Object::string_literal("NoFont")]),
            op("Tf", vec!["Unknown".into(), 12.into()]),
            op("Tj", vec![Object::string_literal("X")]),
            op("Tf", vec!["Bare".into(), 12.into()]),
            op("Tm", vec![1.into(), 0.into(), 0.into(), 1.into(), 72.into(), 600.into()]),
            op("Tj", vec![Object::string_literal("Bare")]),
            op("Tf", vec!["T3".into(), 12.into()]),
            op("Tm", vec![1.into(), 0.into(), 0.into(), 1.into(), 72.into(), 580.into()]),
            op("Tj", vec![Object::string_literal("AB")]),
            op("ET", vec![]),
        ])]
    });
    let text = extract_text(DocumentKind::Pdf, &bytes).unwrap().text;
    assert!(text.contains("NoFont"), "{text}");
    assert!(text.ends_with("Bare\nAB\n"), "{text}");

    let error = extract_text(DocumentKind::Pdf, b"%PDF-1.4 broken").unwrap_err();
    assert!(error.starts_with("This PDF could not be read"), "{error}");
}
