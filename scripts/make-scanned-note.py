#!/usr/bin/env python3
"""Image-only PDF of a synthetic clinic note. No text layer, no real PHI.

Requires Pillow and DejaVu Sans (python3-pil, fonts-dejavu-core).
Writes fixtures/notes/synthetic-scanned-note.pdf.
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "fixtures" / "notes" / "synthetic-scanned-note.pdf"
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"

LINES = [
    ("Synthetic outside clinic note", True),
    ("", False),
    ("Chief Complaint", True),
    ("Cough for three days.", False),
    ("", False),
    ("Assessment", True),
    ("Synthetic upper respiratory illness.", False),
]


def raster() -> Image.Image:
    font = ImageFont.truetype(FONT, 42)
    bold = ImageFont.truetype(BOLD, 46)
    styled = [(text, bold if strong else font) for text, strong in LINES]
    widths = []
    height = 48
    for text, face in styled:
        if not text:
            height += 28
            continue
        box = face.getbbox(text)
        widths.append(box[2] - box[0])
        height += (box[3] - box[1]) + 20
    image = Image.new("RGB", (max(widths) + 96, height + 48), "white")
    draw = ImageDraw.Draw(image)
    y = 40
    for text, face in styled:
        if not text:
            y += 28
            continue
        box = face.getbbox(text)
        draw.text((48, y), text, fill="black", font=face)
        y += (box[3] - box[1]) + 20
    return image


def jpeg_pdf(image: Image.Image) -> bytes:
    from io import BytesIO

    raw = BytesIO()
    image.save(raw, format="JPEG", quality=95)
    data = raw.getvalue()
    width, height = image.size
    content = f"q\n{width} 0 0 {height} 0 0 cm\n/Im1 Do\nQ\n".encode()
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        (
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %d %d] /Contents 4 0 R "
            b"/Resources << /XObject << /Im1 5 0 R >> >> >>" % (width, height)
        ),
        b"<< /Length %d >>\nstream\n" % len(content) + content + b"endstream",
        (
            b"<< /Type /XObject /Subtype /Image /Width %d /Height %d "
            b"/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length %d >>\nstream\n"
            % (width, height, len(data))
        )
        + data
        + b"\nendstream",
    ]
    body = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for index, obj in enumerate(objects, start=1):
        offsets.append(len(body))
        body += f"{index} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(body)
    body += f"xref\n0 {len(objects) + 1}\n".encode()
    body += b"0000000000 65535 f \n"
    for offset in offsets[1:]:
        body += f"{offset:010d} 00000 n \n".encode()
    body += (
        f"trailer << /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF".encode()
    )
    return bytes(body)


def main() -> None:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_bytes(jpeg_pdf(raster()))
    print(OUT, OUT.stat().st_size)


if __name__ == "__main__":
    main()
