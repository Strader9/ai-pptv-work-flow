"""Read submission workbooks and normalize uploaded lesson assets."""

from io import BytesIO
from template_import import read_template
import json
import sys
from zipfile import ZipFile

from PIL import Image, ImageFont, ImageOps


def workbook_input(data):
    from openpyxl import load_workbook

    with ZipFile(BytesIO(data)) as archive:
        if len(archive.infolist()) > 250 or sum(item.file_size for item in archive.infolist()) > 12_000_000:
            raise ValueError("工作簿过大。")
    workbook = load_workbook(BytesIO(data), read_only=True, data_only=False)
    try:
        sheet = workbook.worksheets[0]
        if sheet.max_row and sheet.max_row > 201 or sheet.max_column and sheet.max_column > 30:
            raise ValueError("第一张工作表最多支持 200 页和 30 列。")
        rows = []
        for cells in sheet.iter_rows(max_row=202, max_col=min(sheet.max_column or 30, 30)):
            if any(cell.data_type in ("f", "e") for cell in cells):
                raise ValueError("单元格只能填写文本或数值。请将公式转换为值。")
            row = [str(cell.value) if cell.value is not None else "" for cell in cells]
            if sum(map(len, row)) > 16000:
                raise ValueError("单行内容过长。")
            rows.append(row)
        if rows[201:] and any(rows[201]):
            raise ValueError("第一张工作表最多支持 200 页。")
        return json.dumps(rows[:201], ensure_ascii=False).encode("utf-8")
    finally:
        workbook.close()


def workbook_template(data):
    from openpyxl import Workbook

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "视频稿件"
    sheet.append(json.loads(data))
    sheet.freeze_panes = "A2"
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def image_asset(data, size=(1500, 1000)):
    with Image.open(BytesIO(data), formats=("PNG", "JPEG")) as source:
        if source.width * source.height > 16_000_000:
            raise ValueError("图片像素过大。")
        image = ImageOps.exif_transpose(source).convert("RGBA")
        image.thumbnail(size, Image.Resampling.LANCZOS)
        output = BytesIO()
        image.save(output, "PNG")
        return output.getvalue()


def font_asset(data):
    if data[:4] not in (b"\x00\x01\x00\x00", b"OTTO", b"ttcf"):
        raise ValueError("请选择 TTF、OTF 或 TTC 字体。")
    ImageFont.truetype(BytesIO(data), 24).getmask("Aa 示例")
    return data


if __name__ == "__main__":
    operations = {"read-template": read_template, "read-workbook": workbook_input, "write-workbook": workbook_template,
                  "image": image_asset, "artwork": lambda data: image_asset(data,(1920,1920)), "font": font_asset}
    try:
        sys.stdout.buffer.write(operations[sys.argv[1]](sys.stdin.buffer.read()))
    except (ValueError, OSError, KeyError, OverflowError) as error:
        sys.stderr.write(str(error))
        sys.exit(1)
    except Exception:
        sys.exit(1)
