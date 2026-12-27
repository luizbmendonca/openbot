import { deflateSync } from "node:zlib";

/**
 * An ordinary PDF for tests and e2e scripts: compressed streams, one list of lines per page. A page
 * without lines holds only a picture, as a scanned one does. With `locked` it asks for a password.
 */
export function pdfFixture(
  pages: readonly (readonly string[])[],
  options: { locked?: boolean } = {},
): Buffer {
  const objects: Buffer[] = [];
  const add = (body: string | Buffer) => objects.push(Buffer.from(body));
  const addStream = (entries: string, content: Buffer) => {
    const data = deflateSync(content);
    add(
      Buffer.concat([
        Buffer.from(`<< ${entries} /Filter /FlateDecode /Length ${data.length} >>\nstream\n`),
        data,
        Buffer.from("\nendstream"),
      ]),
    );
  };
  const pageId = (index: number) => 5 + index * 2;
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add(
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${pageId(index)} 0 R`).join(" ")}] >>`,
  );
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  addStream(
    "/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8",
    Buffer.alloc(64, 0x80),
  );
  pages.forEach((lines, index) => {
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 4 0 R >> >> /Contents ${pageId(index) + 1} 0 R >>`,
    );
    const drawn = lines.length
      ? `BT /F1 12 Tf 14 TL 50 780 Td ${lines
          .map((line) => `(${line.replace(/[\\()]/g, "\\$&")}) Tj T*`)
          .join(" ")} ET`
      : "q 400 0 0 400 50 300 cm /Im1 Do Q";
    addStream("", Buffer.from(drawn, "latin1"));
  });
  if (options.locked) {
    // Keys no password gives, the empty one included.
    add(`<< /Filter /Standard /V 1 /R 2 /P -4 /O <${"5a".repeat(32)}> /U <${"a5".repeat(32)}> >>`);
  }

  const chunks = [Buffer.from("%PDF-1.4\n")];
  let length = chunks[0]?.length ?? 0;
  const push = (chunk: Buffer<ArrayBuffer>) => {
    chunks.push(chunk);
    length += chunk.length;
  };
  const offsets = objects.map((body, index) => {
    const at = length;
    push(Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), body, Buffer.from("\nendobj\n")]));
    return `${String(at).padStart(10, "0")} 00000 n \n`;
  });
  const xref = length;
  const locked = options.locked
    ? ` /Encrypt ${objects.length} 0 R /ID [<${"00".repeat(16)}> <${"00".repeat(16)}>]`
    : "";
  push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${locked} >>\nstartxref\n${xref}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(chunks);
}
