import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  HeadingLevel,
  AlignmentType,
} from 'docx';

function parasFromText(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  if (!lines.length) return [new Paragraph({children: [new TextRun({text: '—', italics: true})]})];
  return lines.map((line) => {
    if (!line.trim()) return new Paragraph({children: []});
    // crude markdown-ish: **bold**
    const children = [];
    const re = /\*\*(.+?)\*\*/g;
    let last = 0;
    let m;
    while ((m = re.exec(line))) {
      if (m.index > last) children.push(new TextRun(line.slice(last, m.index)));
      children.push(new TextRun({text: m[1], bold: true}));
      last = m.index + m[0].length;
    }
    if (last < line.length) children.push(new TextRun(line.slice(last)));
    if (!children.length) children.push(new TextRun(line));
    return new Paragraph({children, spacing: {after: 120}});
  });
}

export async function buildMeetingDocx({title, whenLabel, summary, transcript}) {
  const safeTitle = String(title || 'Meeting').slice(0, 120);
  const doc = new Document({
    creator: 'Fluxer Meeting Bot',
    title: safeTitle,
    description: 'Meeting notes',
    sections: [
      {
        properties: {},
        children: [
          new Paragraph({
            heading: HeadingLevel.TITLE,
            children: [new TextRun({text: safeTitle, bold: true})],
          }),
          new Paragraph({
            alignment: AlignmentType.LEFT,
            spacing: {after: 240},
            children: [
              new TextRun({text: whenLabel || '', italics: true, size: 20}),
            ],
          }),
          new Paragraph({
            heading: HeadingLevel.HEADING_1,
            children: [new TextRun('Summary')],
          }),
          ...parasFromText(summary || '_No summary._'),
          new Paragraph({
            heading: HeadingLevel.HEADING_1,
            spacing: {before: 360},
            children: [new TextRun('Transcript')],
          }),
          ...parasFromText(transcript || '_No speech detected._'),
        ],
      },
    ],
  });
  return Packer.toBuffer(doc);
}

export function notesFileName(title, at = new Date()) {
  const stamp = at.toISOString().slice(0, 10);
  const slug = String(title || 'meeting')
    .replace(/[^\w\s-]+/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60) || 'meeting';
  return `${stamp}-${slug}-notes.docx`;
}
