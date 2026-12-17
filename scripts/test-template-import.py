"""Local import checks. No network or configured model required."""
from io import BytesIO
from pathlib import Path
import json
import unittest

from docx import Document
from pptx import Presentation
from pptx.util import Inches
from openpyxl import Workbook
from PIL import Image
from template_import import read_template

picture = Path(__file__).resolve().parents[1] / "web/previews/grid.jpg"


def parsed(item):
    output = BytesIO()
    item.save(output)
    return json.loads(read_template(output.getvalue()))


class TemplateTests(unittest.TestCase):
    def test_presentation(self):
        deck = Presentation()
        for title in ("导入", "内容", "小结"):
            slide = deck.slides.add_slide(deck.slide_layouts[1])
            slide.shapes.title.text = title
            slide.placeholders[1].text = "课堂"
            slide.shapes.add_picture(str(picture), Inches(1), Inches(3), Inches(3))
        result = parsed(deck)
        self.assertEqual(len(result["assets"]), 1)
        self.assertEqual([p["layers"][0]["text"] for p in result["pages"]], ["导入", "内容", "小结"])
        for page in result["pages"]:
            self.assertEqual([item["field"] for item in page["layers"]], ["title", "visual", "artwork"])

    def test_document(self):
        document = Document()
        document.add_heading("教学大纲", level=1)
        self.assertIn("教学大纲", parsed(document)["text"])
        book = Workbook()
        book.active["A1"] = "主题"
        self.assertIn("主题", parsed(book)["text"])
        self.assertEqual(json.loads(read_template("讲义".encode()))["text"], "讲义")

    def test_visual_inputs(self):
        self.assertEqual(len(json.loads(read_template(picture.read_bytes()))["images"]),1)
        buf = BytesIO()
        with Image.open(picture) as page:
            page.save(buf,format="PDF",save_all=True,append_images=[page])
        self.assertEqual(len(json.loads(read_template(buf.getvalue()))["images"]),2)

    def test_unsupported(self):
        self.assertIn("error", json.loads(read_template(b"\x01\x00invalid")))
        self.assertIn("error", json.loads(read_template(b"PKbroken")))


if __name__ == "__main__":
    unittest.main()
