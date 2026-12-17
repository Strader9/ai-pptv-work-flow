"""Decode uploaded templates into local geometry, safe text or bounded visual references."""
import base64
import hashlib
import json
import re
from io import BytesIO
from zipfile import ZipFile
from PIL import Image, ImageOps

def preview(source):
    if source.width * source.height > 24000000:
        raise ValueError("图片超过 2400 万像素")
    im = ImageOps.exif_transpose(source).convert("RGBA")
    im.thumbnail((1280, 960))
    white = Image.new("RGB", im.size, "white")
    white.paste(im, mask=im.getchannel("A"))
    out = BytesIO()
    white.save(out, "JPEG", quality=85)
    return base64.b64encode(out.getvalue()).decode()

def presentation(data):
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE as Shape, PP_PLACEHOLDER as Place
    from pptx.oxml.ns import qn
    from pptx.opc.constants import RELATIONSHIP_TYPE as RT
    from lxml import etree
    deck = Presentation(BytesIO(data))
    if not 1 <= len(deck.slides) <= 24:
        raise ValueError("请使用包含 1 至 24 页的演示文稿")
    pages, assets, seen, warnings = [], [], {}, set()
    sx, sy = 960/deck.slide_width, 540/deck.slide_height
    theme = {"tx1":"172A46","bg1":"FFFFFF","dk1":"172A46","lt1":"FFFFFF","accent1":"4665DD"}
    try:
        blob = deck.slide_master.part.part_related_by(RT.THEME).blob
        palette = etree.fromstring(blob,etree.XMLParser(resolve_entities=False,no_network=True)).find(".//"+qn("a:clrScheme"))
        for entry in palette:
            theme[etree.QName(entry).localname] = entry[0].get("lastClr") or entry[0].get("val")
        theme.update(tx1=theme["dk1"], bg1=theme["lt1"])
    except (KeyError, TypeError, IndexError, AttributeError):
        pass
    def color(node, default=None):
        if node is None:
            return default
        for tag in ["srgbClr","schemeClr","sysClr"]:
            clr=node.find(qn("a:"+tag))
            if clr is not None:
                code=clr.get("lastClr") or clr.get("val","")
                code=theme.get(code,code)
                if re.fullmatch("[a-fA-F0-9]{6}",code or ""):
                    return "#"+code
        return default
    def picture(blob,crop=None):
        token=(hashlib.sha256(blob).digest(),crop)
        if token in seen:
            return seen[token]
        with Image.open(BytesIO(blob),formats=("PNG","JPEG","WEBP","GIF","BMP")) as src:
            if src.width*src.height>16000000:
                raise ValueError("单张图片超过 1600 万像素")
            im=ImageOps.exif_transpose(src).convert("RGBA")
            if crop and any(crop):
                l,t,r,b=crop
                im=im.crop((max(0,l)*im.width,max(0,t)*im.height,min(1,1-r)*im.width,min(1,1-b)*im.height))
            im.thumbnail((1920,1080))
            buf=BytesIO()
            im.save(buf,"PNG")
            assets.append(base64.b64encode(buf.getvalue()).decode())
            if sum(map(len,assets))>13500000:
                raise ValueError("模板内嵌图片过大，请压缩后再导入")
            seen[token]=len(assets)-1
            return seen[token]
    for slide in deck.slides:
        layers=[]
        bg="#ffffff"
        for host in (slide,slide.slide_layout,slide.slide_layout.slide_master):
            fill=host._element.find(".//"+qn("p:bgPr"))
            if fill is None:
                continue
            bg=color(fill.find(qn("a:solidFill")),bg)
            blip=fill.find(".//"+qn("a:blip"))
            if blip is not None and blip.get(qn("r:embed")):
                try:
                    ref=picture(host.part.related_part(blip.get(qn("r:embed"))).blob)
                    layers.append(dict(field="artwork",ref=ref,x=0,y=0,w=960,h=540,text="背景图"))
                except (KeyError,OSError):
                    warnings.add("部分背景图未能读取")
            break
        def walk(shapes,ax,ay,dx=0,dy=0,depth=0):
            if depth>8:
                raise ValueError("组合层级过深")
            for shape in shapes:
                if None in (shape.left,shape.top,shape.width,shape.height):
                    continue
                x,y=shape.left*ax+dx,shape.top*ay+dy
                w,h=shape.width*ax,shape.height*ay
                if shape.shape_type==Shape.GROUP:
                    xf=shape._element.grpSpPr.xfrm
                    if xf is not None and xf.chExt.cx and xf.chExt.cy:
                        mx,my=w/xf.chExt.cx,h/xf.chExt.cy
                        walk(shape.shapes,mx,my,x-xf.chOff.x*mx,y-xf.chOff.y*my,depth+1)
                    continue
                if x>=960 or y>=540 or x+w<=0 or y+h<=0:
                    continue
                box=dict(x=round(x),y=round(y),w=round(w),h=round(h))
                if shape.shape_type==Shape.PICTURE:
                    try:
                        ref=picture(shape.image.blob,(shape.crop_left,shape.crop_top,shape.crop_right,shape.crop_bottom))
                        layers.append(dict(box,field="artwork",ref=ref,text=shape.name))
                    except (KeyError,OSError,AttributeError):
                        warnings.add("部分图片未能读取")
                    continue
                ph=shape.placeholder_format.type if shape.is_placeholder else None
                if ph==Place.PICTURE:
                    layers.append(dict(box,field="image"))
                    continue
                sp=shape._element.find(qn("p:spPr"))
                paint=color(sp.find(qn("a:solidFill"))) if sp is not None else None
                if paint:
                    layers.append(dict(box,field="rect",color=paint))
                if not shape.has_text_frame:
                    warnings.add("图表、媒体或特殊图形需手动检查")
                    continue
                text=shape.text.strip()
                if not text and not ph:
                    continue
                p=shape.text_frame.paragraphs[0]
                run=next(iter(p.runs),None)
                font=run.font if run else p.font
                size=font.size or p.font.size
                field="title" if ph in (Place.TITLE,Place.CENTER_TITLE) else "visual" if ph in (Place.BODY,Place.OBJECT,Place.SUBTITLE) else "fixed"
                field={"{{标题}}":"title","{{正文}}":"visual","{{页码}}":"number","{{图片}}":"image"}.get(text,field)
                ink=color(shape._element.find(".//"+qn("a:rPr")+"/"+qn("a:solidFill")))
                if not ink:
                    ink="#ffffff" if sum(int(bg[i:i+2],16) for i in (1,3,5))<340 else "#192e50"
                align={2:"center",3:"right"}.get(p.alignment,"left")
                layers.append(dict(box,field=field,text=text[:128],size=round(size*sx) if size else 40 if field=="title" else 24,
                                   bold=font.bold if font.bold is not None else field=="title",align=align,color=ink))
        walk(slide.shapes,sx,sy)
        if len(layers)>19:
            raise ValueError("请将单页元素精简至 19 层以内")
        if not layers:
            warnings.add("空白页已保留")
        pages.append(dict(layers=layers,bg=bg))
    return dict(pages=pages,assets=assets,warnings=sorted(warnings),accent="#"+theme["accent1"])

def decode(data):
    if data.startswith(b"PK"):
        with ZipFile(BytesIO(data)) as z:
            entries=z.infolist()
            if len(entries)>1800 or sum(e.file_size for e in entries)>75000000:
                raise ValueError("文件解压后过大")
            for e in entries:
                if e.filename.endswith((".xml",".rels")):
                    raw=z.read(e)
                    if b"<!DOCTYPE" in raw or b"<!ENTITY" in raw:
                        raise ValueError("不支持此 XML 格式")
            if "ppt/presentation.xml" in z.namelist():
                if b"presentationml.template.main+xml" in z.read("[Content_Types].xml"):
                    buf=BytesIO()
                    with ZipFile(buf,"w") as dest:
                        for e in entries:
                            raw=z.read(e)
                            if e.filename=="[Content_Types].xml":
                                raw=raw.replace(b"presentationml.template.main+xml",b"presentationml.presentation.main+xml")
                            dest.writestr(e.filename,raw)
                    data=buf.getvalue()
                return presentation(data)
            if "word/document.xml" in z.namelist():
                from docx import Document
                doc=Document(BytesIO(data))
                lines=[(p.style.name if p.style else "")+" "+p.text for p in doc.paragraphs if p.text.strip()]
                for table in doc.tables:
                    lines+=[" | ".join(c.text for c in row.cells) for row in table.rows[:50]]
                return {"text":"\n".join(lines)}
            if "xl/workbook.xml" in z.namelist():
                from openpyxl import load_workbook
                wb=load_workbook(BytesIO(data),read_only=True,data_only=True)
                return {"text":"\n".join(" | ".join(str(v or "") for v in row) for row in wb.active.iter_rows(max_row=100,max_col=20,values_only=True))}
            if "content.xml" in z.namelist():
                from lxml import etree
                root=etree.fromstring(z.read("content.xml"),etree.XMLParser(resolve_entities=False,no_network=True))
                return {"text":" ".join(root.itertext())}
            raise ValueError("无法识别压缩包内的模板")
    if data.startswith(b"%PDF"):
        import pypdfium2 as pdf
        doc=pdf.PdfDocument(data)
        if not 1<=len(doc)<=12:
            raise ValueError("PDF 请分成每份不超过 12 页")
        images=[]
        for page in doc:
            scale=1200/max(page.get_size())
            images.append(preview(page.render(scale=scale).to_pil()))
        return {"images":images}
    try:
        with Image.open(BytesIO(data), formats=("PNG","JPEG","GIF","WEBP","BMP","TIFF","PSD","ICO")) as im:
            return {"images":[preview(im)]}
    except Image.UnidentifiedImageError:
        pass
    for codec in ("utf-8-sig","utf-16" if data[:2] in (b"\xff\xfe",b"\xfe\xff") else "gb18030"):
        try:
            text=data.decode(codec)
        except UnicodeError:
            continue
        if text.strip() and not re.search(r"[\x00-\x08\x0e-\x1f]",text):
            return {"text":text}
    raise ValueError("无法直接解析该格式，请导出为 PPTX、PDF 或页面截图")

def read_template(data):
    try:
        result=decode(data)
        if "text" in result and not 0<len(result["text"].strip())<=40000:
            raise ValueError("文本为空或超过 4 万字，请精简后再试")
    except ValueError as error:
        result={"error":str(error)[:100] if str(error)[:1] and ord(str(error)[0])>127 else "模板格式异常，请检查文件"}
    except ImportError:
        result={"error":"服务器缺少模板解析依赖，请安装 requirements-render.txt"}
    except Exception:
        result={"error":"无法解析文件，请检查是否加密或损坏，或导出为 PDF"}
    return json.dumps(result,ensure_ascii=False).encode()
