import assert from 'node:assert/strict';
import test from 'node:test';
import { openPdfDocument } from '../../packages/engine/dist/pdf/pdf-document.js';
import { renderPdfPageMarkdown } from '../../packages/engine/dist/pdf/pdf-layout.js';

/** Builds a one-page PDF. `objects` follow the first five, numbered from 6. */
function pdf(content: string, { objects = [] as string[], page = '', resources = '', catalog = '' } = {}): Uint8Array {
  const body = [
    `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> ${resources} >> ${page} >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...objects,
  ];
  let out = '%PDF-1.7\n';
  const at = body.map((o, i) => {
    const pos = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return pos;
  });
  const xref = out.length;
  out += `xref\n0 ${body.length + 1}\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${body.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Uint8Array.from(out, (c) => c.charCodeAt(0));
}
const stream = (dict: string, data: string) => `<< ${dict} /Length ${data.length} >>\nstream\n${data}\nendstream`;
const read = async (bytes: Uint8Array) => {
  const doc = await openPdfDocument(bytes);
  try {
    return (await doc.getPageLayout(1))!;
  } finally {
    await doc.close();
  }
};
const textOf = async (bytes: Uint8Array) => (await read(bytes)).blocks.map((b) => b.text).join('\n');
const say = (text: string, y: number, size = 11) => `BT /F1 ${size} Tf 60 ${y} Td (${text}) Tj ET\n`;
const SEEN = say('Visible line', 740);

test('text under a later opaque paint is not read', async () => {
  const gstates = '/ExtGState << /M << /BM /Multiply >> /H << /ca 0.95 >> >>';
  const image = stream('/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8', '\xff');
  const covers: Record<string, string> = {
    'white box': 'q 1 1 1 rg 50 692 300 22 re f Q',
    'black box': 'q 0 0 0 rg 50 692 300 22 re f Q',
    'almost opaque box': 'q /H gs 1 1 1 rg 50 692 300 22 re f Q',
    'black box, multiply': 'q /M gs 0 0 0 rg 50 692 300 22 re f Q',
    'thick line': 'q 1 1 1 RG 24 w 50 703 m 350 703 l S Q',
    image: 'q 300 0 0 22 50 692 cm /Im0 Do Q',
    'curved shape': 'q 1 1 1 rg 40 703 m 40 760 400 760 400 703 c 400 640 40 640 40 703 c f Q',
    'narrow strips': `q 1 1 1 rg ${Array.from({ length: 200 }, (_, i) => `${50 + i * 1.5} 692 1.6 22 re f`).join(' ')} Q`,
  };
  for (const [name, paint] of Object.entries(covers)) {
    const text = await textOf(pdf(SEEN + say('SECRET WORDS', 700) + paint, { resources: `${gstates} /XObject << /Im0 6 0 R >>`, objects: [image] }));
    assert.match(text, /Visible line/, name);
    assert.doesNotMatch(text, /SECRET|WORDS/, name);
  }
});

test('a paint that leaves the text readable does not remove it', async () => {
  const resources = '/ExtGState << /M << /BM /Multiply >> /L << /ca 0.3 >> >>';
  const paints: Record<string, string> = {
    'frame around it': 'q 0 0 0 rg 40 680 400 40 re 45 685 390 30 re f* Q',
    highlighter: 'q /M gs 1 1 0 rg 50 692 300 22 re f Q',
    'light veil': 'q /L gs 1 1 0 rg 50 692 300 22 re f Q',
    underline: 'q 0 0 0 RG 1 w 60 698 m 200 698 l S Q',
    'strike-through': 'q 1 0 0 RG 1.5 w 60 703 m 200 703 l S Q',
    'clipped away': 'q 300 100 50 50 re W n 1 1 1 rg 50 692 300 22 re f Q',
    'clipped by a triangle': 'q 400 600 m 500 600 l 50 800 l h W n 1 1 1 rg 0 0 612 792 re f Q',
    'painted before': '',
  };
  for (const [name, paint] of Object.entries(paints)) {
    const before = name === 'painted before' ? 'q 0.9 0.9 0.9 rg 50 692 300 22 re f Q\n' : '';
    assert.match(await textOf(pdf(before + SEEN + say('READABLE WORDS', 700) + paint, { resources })), /READABLE WORDS/, name);
  }
});

test('a black box over a part of a line removes that part only', async () => {
  const text = await textOf(pdf(SEEN + say('Name of the witness: SECRETNAME', 700) + 'q 0 g 166 692 200 22 re f Q'));
  assert.match(text, /Name of the witness/);
  assert.doesNotMatch(text, /SECRETNAME|CRETNA/);
});

test('a layer that is switched off is not read, a layer that is on is', async () => {
  const layer = (name: string, text: string, y: number) => `/OC /${name} BDC ${say(text, y)} EMC\n`;
  const text = await textOf(pdf(
    SEEN + layer('Off', 'SECRET LAYER', 700) + layer('On', 'Open layer', 680) + `/OC /Off BDC q 1 1 1 rg 0 0 612 792 re f Q EMC\n`,
    {
      resources: '/Properties << /Off 6 0 R /On 7 0 R >>',
      objects: ['<< /Type /OCG /Name (Off) >>', '<< /Type /OCG /Name (On) >>'],
      catalog: '/OCProperties << /OCGs [6 0 R 7 0 R] /D << /Order [6 0 R 7 0 R] /OFF [6 0 R] >> >>',
    },
  ));
  assert.match(text, /Visible line/);
  assert.match(text, /Open layer/);
  assert.doesNotMatch(text, /SECRET/);
});

test('an annotation can cover a text, a highlight does not', async () => {
  const annot = (subtype: string, color: string) => pdf(SEEN + say('MARKED WORDS', 700), {
    page: '/Annots [6 0 R]',
    objects: [
      `<< /Type /Annot /Subtype /${subtype} /F 4 /Rect [50 692 350 714] /QuadPoints [50 714 350 714 50 692 350 692] /AP << /N 7 0 R >> >>`,
      stream('/Type /XObject /Subtype /Form /BBox [0 0 300 22]', `${color} rg 0 0 300 22 re f`),
    ],
  });
  assert.doesNotMatch(await textOf(annot('Square', '1 1 1')), /MARKED/);
  assert.match(await textOf(annot('Highlight', '1 1 0')), /MARKED WORDS/);
});

test('a cell slightly lower than its label stays on its row', async () => {
  const rows = ['Large room', 'Small room', 'Meeting room', 'Kitchen'];
  const content = rows.map((r, i) =>
    `BT /F1 10 Tf 60 ${700 - i * 20} Td (${r}) Tj ET BT /F1 10 Tf 300 ${694 - i * 20} Td (1${i},50) Tj ET\n`).join('');
  const text = await textOf(pdf(content));
  rows.forEach((r, i) => assert.match(text, new RegExp(`\\| ${r} \\| 1${i},50 \\|`)));
});

test('two columns with a gutter of 8 points are read one after the other', async () => {
  const line = (x: number, y: number, t: string) => `BT /F1 10 Tf ${x} ${y} Td (${t}) Tj ET\n`;
  let content = '';
  for (let i = 0; i < 8; i++) {
    content += line(60, 700 - i * 13, `left${i} the first column goes on with words`);
    content += line(246, 700 - i * 13, `right${i} the second one tells another story`);
  }
  const text = await textOf(pdf(content));
  assert.ok(text.indexOf('left7') < text.indexOf('right0'), text);
});

test('a bullet or a section number is not a column', async () => {
  let content = '';
  for (let i = 0; i < 8; i++) content += `BT /F1 10 Tf 60 ${700 - i * 13} Td (2.${i}) Tj 22 0 Td (Section title number ${i} of the document) Tj ET\n`;
  assert.match(await textOf(pdf(content)), /2\.3 Section title number 3/);
});

test('fields are listed with the words next to them; a tooltip that no page prints is not shown', async () => {
  const labels = ['Name', 'Email', 'Phone'];
  const { fields } = await read(pdf(labels.map((l, i) => say(l, 700 - i * 30)).join(''), {
    page: '/Annots [6 0 R 7 0 R 8 0 R]',
    objects: labels.map((l, i) =>
      `<< /Type /Annot /Subtype /Widget /FT /Tx /F 4 /T (f${i}) /TU (Applicant details) /Rect [120 ${696 - i * 30} 300 ${712 - i * 30}] >>`),
    catalog: '/AcroForm << /Fields [6 0 R 7 0 R 8 0 R] >>',
  }));
  assert.deepEqual(fields.map((f) => f.name), labels);
});

test('a page of drawn letters is not called empty; a blank page is', async () => {
  const { renderPdfPageMarkdown } = await import('../../packages/engine/dist/pdf/pdf-layout.js');
  const shown = async (content: string) => renderPdfPageMarkdown(await read(pdf(content)), 1);
  assert.match(await shown('0 g 60 700 20 30 re f 100 700 20 30 re f'), /no text layer, but it is not blank/);
  assert.match(await shown('1 g 0 0 612 792 re f'), /empty page/);
});

test('what a file declares but does not paint is not shown: title, bookmarks, field values, links', async () => {
  const at = (y: number) => `/Rect [120 ${y} 300 ${y + 16}]`;
  const form = (content: string) => `<< /Type /XObject /Subtype /Form /BBox [0 0 180 16] /Resources << /Font << /F1 5 0 R >> >> /Length ${content.length} >>\nstream\n${content}\nendstream`;
  const white = 'BT 1 g /F1 10 Tf 2 4 Td (HIDDENVALUE) Tj ET';
  const black = 'BT 0 g /F1 10 Tf 2 4 Td (Paris) Tj ET';
  const file = pdf(say('City', 700) + say('Town', 660) + `BT /F1 10 Tf 120 604 Td (COVERED) Tj ET 1 g 115 598 200 20 re f`, {
    page: '/Annots [6 0 R 7 0 R 8 0 R]',
    objects: [
      `<< /Type /Annot /Subtype /Widget /FT /Tx /F 4 /T (a) /TU (HIDDENTIP) /V (HIDDENVALUE) ${at(696)} /AP << /N 9 0 R >> >>`,
      `<< /Type /Annot /Subtype /Widget /FT /Tx /F 4 /T (b) /V (Paris) ${at(656)} /AP << /N 10 0 R >> >>`,
      `<< /Type /Annot /Subtype /Link ${at(600)} /A << /S /URI /URI (https://hidden.example/) >> >>`,
      form(white),
      form(black),
      '<< /Type /Outlines /First 12 0 R /Last 12 0 R /Count 1 >>',
      '<< /Title (HIDDENMARK) /Parent 11 0 R /Dest [3 0 R /Fit] >>',
    ],
    catalog: '/AcroForm << /Fields [6 0 R 7 0 R] >> /Outlines 11 0 R',
  });
  const { openPdfDocument } = await import('../../packages/engine/dist/pdf/pdf-document.js');
  const doc = await openPdfDocument(new Uint8Array(file));
  try {
    const layout = await doc.getPageLayout(1);
    assert.deepEqual(layout!.fields.map((f) => [f.name, f.value]), [['City', ''], ['Town', 'Paris']]);
    assert.deepEqual(layout!.links, []);
    const shown = JSON.stringify([doc.title, await doc.getOutline(), await doc.getOutlinePreview(), layout!.fields, layout!.blocks]);
    assert.doesNotMatch(shown, /HIDDEN|COVERED/);
  } finally {
    await doc.close();
  }
});

test('gradients, patterns, clips and thin lines are judged by what they paint', async () => {
  const text = SEEN + say('SOME WORDS', 700);
  const seen = async (content: string, more = {}) => /SOME WORDS/.test(await textOf(pdf(content, more)));
  const ramp = '/Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [1 0 0] /N 1 >>';
  const shading = (dict: string) => ({ resources: '/Shading << /S 6 0 R >>', objects: [`<< /ColorSpace /DeviceRGB ${ramp} ${dict} >>`] });
  const tile = (paint: string) => ({
    resources: '/Pattern << /P 6 0 R >>',
    objects: [stream('/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 40 40] /XStep 40 /YStep 40 /Resources << >>', paint)],
  });
  const circle = (r: number) => Array.from({ length: 600 }, (_, i) =>
    `${(306 + r * Math.cos(i / 95.5)).toFixed(1)} ${(396 + 1.3 * r * Math.sin(i / 95.5)).toFixed(1)} ${i ? 'l' : 'm'}`).join(' ') + ' h ';
  const lines = `q 1 1 1 RG 1.9 w ${Array.from({ length: 20 }, (_, i) => `50 ${694 + i * 1.2} m 350 ${694 + i * 1.2} l S`).join(' ')} Q`;

  assert.ok(await seen(`${text}/S sh`, shading('/ShadingType 2 /Coords [0 0 0 100]')), 'a gradient at the foot of the page');
  assert.ok(!(await seen(`${text}/S sh`, shading('/ShadingType 2 /Coords [0 0 0 100] /Extend [true true]'))), 'a gradient that fills the page');
  assert.ok(await seen(`${text}/S sh`, shading('/ShadingType 3 /Coords [500 100 0 500 100 30]')), 'a round gradient in a corner');
  assert.ok(await seen(`${text}/Pattern cs /P scn 0 0 612 792 re f`, tile('0.9 g 1 1 1 1 re f')), 'a pattern of small dots');
  assert.ok(!(await seen(`${text}/Pattern cs /P scn 0 0 612 792 re f`, tile('1 g 0 0 40 40 re f'))), 'a pattern of full squares');
  assert.ok(await seen(`${text}0.8 g ${circle(300)}${circle(299)}f*`), 'a thin ring around the text');
  assert.ok(await seen(`${text}1 g 0.5 w 50 703 m 350 703 l S`), 'one thin line');
  assert.ok(!(await seen(text + lines)), 'lines side by side');
  assert.ok(!(await seen(`${SEEN}q 0 0 m 612 0 l 612 792 l h W n ${say('SOME WORDS', 700)}Q`)), 'text outside a triangular clip');
});

test('a very wide stroke stops where its line stops', async () => {
  // Statistical tables shade a column with a segment of 0.6 pt and a line width of 500 pt.
  const wide = (cap: string, more = '') => `q ${cap} 1 1 1 RG 400 w 100 500 m 100 501 l ${more} S Q`;
  assert.match(await textOf(pdf(SEEN + say('Total 5,874', 600) + wide(''))), /Total 5,874/);
  assert.match(await textOf(pdf(SEEN + say('Total 5,874', 600) + wide('', '100 502 l'))), /Total 5,874/);
  assert.doesNotMatch(await textOf(pdf(SEEN + say('Total 5,874', 600) + wide('1 J'))), /Total/);
  assert.doesNotMatch(await textOf(pdf(SEEN + say('Total 5,874', 600) + wide('2 J'))), /Total/);
});

test('a page number centred under two columns does not join them', async () => {
  let content = '';
  for (let i = 0; i < 20; i++) {
    for (const [x, side] of [[60, 'left'], [310, 'right']] as const) content += `BT /F1 10 Tf ${x} ${720 - i * 14} Td (The ${side} column holds words on line ${String(i).padStart(2, '0')} here) Tj ET\n`;
  }
  const layout = await read(pdf(content + 'BT /F1 10 Tf 296 60 Td (4171) Tj ET'));
  const text = layout.blocks.map((b) => b.text).join('\n');
  assert.equal(layout.columns, 2);
  assert.ok(text.indexOf('left column holds words on line 19') < text.indexOf('right column holds words on line 00'), text);
  assert.match(text, /4171/);
});

test('the invisible layer of a scan needs the option, is marked, and survives a printed stamp', async () => {
  const image = stream('/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8', '\xc0');
  const hidden = Array.from({ length: 6 }, (_, i) => `BT 3 Tr /F1 11 Tf 60 ${700 - i * 20} Td (Scanned line ${i}) Tj ET`).join('\n');
  const bytes = () => pdf(`q 612 0 0 792 0 0 cm /Im0 Do Q\n${hidden}\nBT 0 Tr /F1 11 Tf 60 40 Td (Stamp 12) Tj ET`, { resources: '/XObject << /Im0 6 0 R >>', objects: [image] });
  for (const allowInvisibleOcr of [false, true]) {
    const doc = await openPdfDocument(bytes());
    const shown = renderPdfPageMarkdown((await doc.getPageLayout(1, { allowInvisibleOcr }))!, 1, {});
    assert.match(shown, /Stamp 12/);
    assert.equal(/Scanned line 3/.test(shown), allowInvisibleOcr, shown);
    assert.match(shown, allowInvisibleOcr ? /unverified/ : /6 invisible OCR run\(s\) withheld/);
    assert.equal((await doc.search('Scanned line 3', { allowInvisibleOcr })).length > 0, allowInvisibleOcr);
    await doc.close();
  }
});

test('a title or a caption across two long columns does not close their gutter', async () => {
  const line = (x: number, y: number, t: string) => `BT /F1 10 Tf ${x} ${y} Td (${t}) Tj ET\n`;
  let content = line(150, 740, 'A caption of one sentence that stands across them');
  for (let i = 10; i < 40; i++) {
    content += line(60, 830 - i * 13, `left${i} the first column goes on with words`);
    content += line(252, 830 - i * 13, `right${i} the second one tells another story`);
  }
  const text = await textOf(pdf(content));
  assert.ok(text.indexOf('caption') < text.indexOf('left10') && text.indexOf('left39') < text.indexOf('right10'), text);
});
