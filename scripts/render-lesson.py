"""Render an editable lesson's script, board animations and narration to an MP4."""
from functools import lru_cache
import asyncio
import base64
import hashlib
import uuid
from io import BytesIO
from itertools import groupby
import json
import math
import os
from pathlib import Path
import random
import re
import shutil
import subprocess
import sys
import tempfile
import wave

from PIL import Image, ImageDraw, ImageFont, ImageOps

W, H = 1920, 1080
COLORS = {"chalk": "#f7f4db", "highlight": "#f5d58c", "mint": "#a9e4cb", "dim": "#dcdfc6"}
FONT_DIRECTORY = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
FONT_FILES = [FONT_DIRECTORY / "msyh.ttc", FONT_DIRECTORY / "msyhbd.ttc"]
PROJECT_FONT = None


@lru_cache(maxsize=96)
def font(size, bold=False):
    if PROJECT_FONT is not None:
        return ImageFont.truetype(BytesIO(PROJECT_FONT), size)
    return ImageFont.truetype(str(FONT_FILES[bold]), size)


@lru_cache(maxsize=256)
def wrapped(text, face, width):
    lines = []
    for paragraph in text.splitlines() or [""]:
        line = ""
        for char in paragraph:
            if line and face.getlength(line + char) > width:
                if char in "，。！？：；、）”" and len(line)>1:
                    lines.append(line[:-1])
                    line = line[-1]
                else:
                    lines.append(line)
                    line = ""
            line += char
        lines.append(line)
    return lines


def board_background():
    image = Image.new("RGB", (W, H), "#e3ead8")
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 935, W, H), fill="#c3d3aa")
    rng = random.Random(19)
    for _ in range(90):
        x = rng.choice((rng.randint(-50, 80), rng.randint(1840, 1980)))
        y = rng.randint(100, H)
        spread = rng.randint(18, 72)
        draw.ellipse((x - spread, y - spread, x + spread, y + spread), fill=rng.choice(("#a9c18b", "#86ab73", "#6d9a69")))
    draw.rounded_rectangle((87, 83, 1841, 1012), 36, fill="#7e8c66")
    draw.rounded_rectangle((69, 62, 1824, 993), 34, fill="#a76f40")
    draw.rounded_rectangle((80, 73, 1813, 980), 25, fill="#d5a477")
    draw.rounded_rectangle((99, 92, 1794, 962), 16, fill="#234d3d")
    overlay = Image.new("RGB", (W, H))
    odraw = ImageDraw.Draw(overlay)
    for y in range(96, 959):
        blend = int(10 * (1 - abs(y - 477) / 600))
        odraw.line((105, y, 1788, y), fill=(27 + blend, 69 + blend, 53 + blend))
    for _ in range(2600):
        x, y = rng.randrange(108, 1785), rng.randrange(105, 952)
        odraw.point((x, y), fill=rng.choice(((38, 83, 65), (32, 73, 58))))
    image.paste(overlay.crop((105, 100, 1788, 954)), (105, 100))
    return image


def caption_chunks(script):
    result = []
    stops = r'(?:[。！？；!?]+|;(?=\s)|\.(?=\s+[A-Z]))[”’）)\]】"]*|\r?\n'
    ends = [match.end() for match in re.finditer(stops, script)] + [len(script)]
    start = 0
    for end in ends:
        part = script[start:end].strip()
        start = end
        while len(part) > 28:
            split = max((i+1 for i,c in enumerate(part[:28]) if i >= 9 and c in "，、：, "), default=26)
            while split > 10:
                left, right = part[split-1:split+1]
                if not (left.isascii() and right.isascii() and
                        (left.isalnum() or left in ".-") and (right.isalnum() or right in ".-")):
                    break
                split -= 1
            if split == 10:
                split = 28
            result.append(part[:split])
            part = part[split:].strip()
        if part:
            result.append(part)
    return result


def planting_problem(source):
    if "植树" not in source or re.search(r"两侧|两边|不种|环形|都不|长\d+\.\d+", source):
        return None
    if not re.search(r"两端都|起点.{0,8}终点.{0,4}都", source):
        return None
    length = re.search(r"长(?:度)?(?:是|为)?\s*(\d{1,5})\s*米", source)
    spacing = re.search(r"每隔?\s*(\d{1,5})\s*米", source)
    if length and spacing:
        total, unit = int(length[1]), int(spacing[1])
        if unit and total and total % unit == 0:
            return total, unit, total // unit


def garden_art(d):
    rng = random.Random(741)
    for y in range(750):
        t = min(1,y/650)
        d.line((0,y,W,y),fill=tuple(round(a+(b-a)*t) for a,b in zip((187,228,246),(255,249,219))))
    for radius,color in [(108,"#ffedb2"),(90,"#ffcf6b")]:
        d.ellipse((1640-radius,330-radius,1640+radius,330+radius),fill=color)
    for x,y,s in [(1460,376,1.2),(1790,270,.85),(1150,185,.65),(-55,375,1)]:
        for dx,dy,r in [(0,0,26),(46,-24,42),(100,-8,29),(137,0,20)]:
            d.ellipse((x+s*(dx-r),y+s*(dy-r),x+s*(dx+r),y+s*(dy+r)),fill="#fffdf1")
        d.rounded_rectangle((x-10*s,y,x+140*s,y+22*s),10,fill="#fffdf1")
    for x,y in [(1295,298),(1350,269),(1398,316)]:
        for dx in [-17,0]:
            d.arc((x+dx,y,x+dx+17,y+17),200,345,fill="#407380",width=3)
    for layer,(color,base) in enumerate([("#abd4c4",565),("#88bdb0",615),("#afd38b",663),("#85bb74",712)]):
        points = []
        for x in range(0,W+1,4):
            wave = math.sin(x/159+layer*4)*45+math.cos(x/75+layer)*16
            y = base+wave*(abs(x-960)/960)**1.6
            points.append((x,y))
        d.polygon([(0,H)]+points+[(W,H)],fill=color)
    for x in [15,65,116,166,1768,1810,1870,1912]:
        y = rng.randint(590,670)
        d.rounded_rectangle((x-17,y-102,x+17,y),17,fill="#528e7c")
        d.line((x,y-57,x,y+27),fill="#467969",width=5)
    d.rectangle((0,743,W,822),fill="#f9dea9")
    d.rectangle((0,816,W,829),fill="#e8c48a")
    for i in range(145):
        x,y=rng.randrange(W),rng.randrange(765,813)
        if 200<x<1720:
            continue
        d.ellipse((x,y,x+10,y+4),fill="#e1b575")
    for i in range(330):
        x,y = rng.randrange(W),rng.randrange(848,H)
        d.line([(x-6,y-10),(x,y),(x+8,y-14)],fill=rng.choice(["#67a66a","#a9cd77"]),width=3)
        if i%9==0:
            for dx,dy in [(-6,0),(6,0),(0,-6),(0,6)]:
                d.ellipse((x+dx-4,y+dy-4,x+dx+4,y+dy+4),fill="#fff9dc")
            d.ellipse((x-4,y-4,x+4,y+4),fill="#e9aa46")


def orchard_tree(d,x,y,i):
    rng = random.Random(i+42)
    y0 = y-rng.randrange(91,103)
    d.ellipse((x-33,y-18,x+38,y-6),fill="#5c9963")
    d.polygon([(x-8,y-4),(x-3,y0),(x+4,y0),(x+8,y-4)],fill="#89482c")
    for dx in [-18,17]:
        d.line((x,y-33,x+dx,y-63),fill="#89482c",width=5)
    deep,mid,light = [("#126453","#228061","#68aa56"),("#176251","#398957","#8abb58"),("#175948","#21755b","#50a362")][i%3]
    for dx,dy,r,col in [(0,11,37,deep),(-20,9,25,mid),(19,7,25,deep),(5,-5,31,mid),(-7,-17,24,light),(-20,-6,17,light)]:
        d.ellipse((x+dx-r,y0+dy-r,x+dx+r,y0+dy+r),fill=col)
    for dx,dy in [(-14,-20),(-5,-28),(20,3),(-28,8),(0,17)]:
        d.arc((x+dx-4,y0+dy,x+dx+4,y0+dy+7),5,160,fill="#c1db79",width=2)


def notebook_art(d):
    d.rectangle((0,0,W,H),fill="#ccdfeb")
    d.rounded_rectangle((103,56,1845,1042),32,fill="#a3bfce")
    d.rounded_rectangle((85,38,1828,1022),32,fill="#fffdf5")
    for x in range(154,1805,44):
        d.line((x,72,x,995),fill="#dae7e8",width=2)
    for y in range(75,997,44):
        d.line((140,y,1791,y),fill="#dae7e8",width=2)
    d.line((176,63,176,997),fill="#dfb2a9",width=3)
    for y in range(108,986,86):
        d.ellipse((112,y-11,136,y+13),fill="#6a899e")
        d.rounded_rectangle((66,y-5,129,y+6),5,fill="#294158")
    d.polygon([(1490,26),(1762,49),(1757,99),(1485,76)],fill="#f6cc76")
    d.polygon([(1491,766),(1715,711),(1722,739),(1498,794)],fill="#e5a031")
    d.polygon([(1491,766),(1453,791),(1498,794)],fill="#d6aa74")
    d.polygon([(1466,783),(1453,791),(1469,792)],fill="#294158")
    d.line((1495,774,1711,721),fill="#ffd873",width=7)
    d.line((1703,715,1710,743),fill="#21384b",width=12)



def background_for(style, bg, accent):
    if style == "board":
        return board_background()
    image = Image.new("RGB", (W,H),bg)
    d = ImageDraw.Draw(image)
    if style == "garden":
        garden_art(d)
    elif style == "grid":
        notebook_art(d)
    elif style == "editorial":
        d.ellipse((1290,-640,2360,417),fill="#d4def9")
        for r in range(230,430,40):
            d.ellipse((1760-r,-r,1760+r,r),outline="#f7f9ff",width=3)
        d.rounded_rectangle((100,92,136,338),18,fill=accent)
    elif style == "classic":
        d.rectangle((0,0,W,14),fill=accent)
    return image


class LessonLayoutError(ValueError):
    pass


def fit(text,width,height,maximum):
    for size in range(maximum,19,-3):
        face = font(size,True)
        lines = wrapped(text,face,width)
        if len(lines)*int(size*1.34) <= height:
            return face,lines
    raise LessonLayoutError("Too much text in one scene")


def block(d,box,text,color,size,center=True,focus="",accent=None,reveal=1):
    x,y,w,h = box
    face,lines = fit(text,w,h,size)
    line_h = int(face.size*1.34)
    top = y+(h-line_h*len(lines))//2
    flat = text.replace("\n","")
    start = flat.find(focus) if focus else -1
    offset = 0
    for i,line in enumerate(lines):
        pos = x+(w-face.getlength(line))/2 if center else x
        a,b = max(0,start-offset),min(len(line),start+len(focus)-offset)
        offset += len(line)
        if i >= math.ceil(len(lines)*reveal):
            continue
        baseline = top+i*line_h
        d.text((pos,baseline),line,font=face,fill=color,anchor="lt")
        if start >= 0 and a < b:
            d.line((pos+face.getlength(line[:a]),baseline+face.size+5,
                    pos+face.getlength(line[:b]),baseline+face.size+5),fill=accent,width=5)


def smooth(x):
    t = min(1.,max(0.,x))
    return t*t*(3-2*t)


@lru_cache(maxsize=48)
def sapling(i,garden,ink):
    sprite = Image.new("RGBA",(104,156))
    d = ImageDraw.Draw(sprite)
    if garden:
        orchard_tree(d,52,152,i)
    else:
        d.line((52,42,52,148),fill=ink,width=6)
        for h in [119,88]:
            d.line([(18,195-h),(52,139-h),(86,195-h),(18,195-h)],fill=ink,width=5,joint="curve")
    return sprite


def guide(d,x,y,seconds):
    # A small butterfly travels from one planting position to the next.
    x += 8*math.sin(3*seconds)
    y += 4*math.sin(4*seconds)
    span = 14+8*math.sin(seconds*18)
    for sign in (-1,1):
        cx = x+sign*span*.63
        d.ellipse((cx-span*.59,y-18,cx+span*.59,y+1),fill="#ffb42c",outline="#803817",width=2)
        d.ellipse((cx-6,y-3,cx+6,y+9),fill="#f97c36",outline="#803817",width=2)
        d.line((x,y-9,x+sign*6,y-20),fill="#502f24",width=2)
    d.rounded_rectangle((x-3,y-12,x+3,y+7),3,fill="#512f23")


def animate_path(image,problem,style,ink,accent,stage,t,seconds,state):
    total,unit,gaps = problem
    n = min(gaps,14)
    left,right,y = 263,1657,757
    step = (right-left)/n
    d = ImageDraw.Draw(image)
    garden = style=="garden"
    # Keep previously planted trees visible across sentences and page changes.
    old,old_x,old_length = state
    target = {"line":old,"first":1,"second":2}.get(stage,n+1)
    target = max(old,target)
    travel = smooth(t/.85)
    if stage=="count":
        travel = smooth((t-.18)/.77)
    length = old_length+(1-old_length)*travel
    end = left+(right-left)*length
    d.line((left,y,end,y),fill=ink,width=5)
    d.line([(left,585),(left,570),(end,570),(end,585)],fill=accent,width=3)
    d.text((960,515),f"全长 {total} 米",font=font(34,True),fill=accent,anchor="mt")
    if stage=="count":
        target_x = right
    elif stage=="line":
        target_x = right if old_length<1 else left
    elif stage=="extra":
        target_x = left
    elif stage=="second" and old>=2:
        target_x = left+step/2
    elif stage=="all" and old==target:
        target_x = right if old_x<960 else left
    else:
        target_x = left+(target-1)*step
    xguide = old_x+(target_x-old_x)*travel
    if stage=="count":
        xguide = old_x+(left-old_x)*smooth(t/.18)+(right-left)*travel
    if target>old:
        if target-old==1:
            sweep = (t-.28)/.60
        else:
            sweep = (target-old-1)*smooth(t/.80)+1.5*smooth((t-.75)/.24)
            xguide = old_x+(target_x-old_x)*smooth(t/.80)
    for i in range(target):
        if gaps>n and i==n//2:
            continue
        x = round(left+i*step)
        scale = 1
        if i>=old:
            f = (sweep-(i-old))/min(1.5, target-old)
            scale = smooth(f*1.22)
            if scale<=0:
                continue
            scale += .055*math.sin(math.pi*smooth((f-.55)/.56))
        sprite = sapling(i,garden,ink)
        if scale!=1:
            sprite = sprite.resize((max(1,round(104*scale)),max(1,round(156*scale))),Image.Resampling.BILINEAR)
        image.paste(sprite,(x-sprite.width//2,y-round(152*scale)),sprite)
        d.ellipse((x-5,y-5,x+5,y+5),fill=accent)
        if stage=="count" and i and gaps<=n:
            amount = smooth((travel*n-i+1)*1.5)
            if amount>0:
                d.line((x-step,y,x-step+amount*step,y),fill=accent,width=7)
                d.text((x-step/2,y+19+10*(1-amount)),str(i),font=font(max(1,round(29*amount)),True),fill=accent,anchor="mt")
    if target>=2 and stage!="count":
        u = smooth(t/.65) if old<2 else 1
        d.line((left,y,left+step*u,y),fill=accent,width=8)
        if u>.01:
            d.text((left+step/2,y+19),f"{unit} 米",font=font(max(1,round(28*u)),True),fill=ink,anchor="mt")
    if gaps>n:
        d.text((960,y-26),"···",font=font(42,True),fill=ink,anchor="mt")
        d.text((960,780),"省略部分间隔",font=font(24),fill=ink,anchor="mt")
    if stage=="extra":
        d.arc((left-54,y-152,left+54,y+16),-90,-90+360*smooth(t/.48),fill=accent,width=6)
    if garden:
        # Fly through the clear strip between the ruler and the treetops.
        guide(d,xguide,604-3*math.sin(math.pi*travel),seconds)
    else:
        d.ellipse((xguide-8,585,xguide+8,601),fill=accent)
    return target,target_x,1


def opening_frames(fps, seconds=.8):
    return round(seconds*fps)


def tree_at_page_end(data,scene,background,problem,state,stop_before_last=False):
    style = data.get("style","board")
    theme = data.get("theme",{})
    ink,accent = theme.get("ink",COLORS["chalk"]),theme.get("accent",COLORS["highlight"])
    if style=="garden":
        ink,accent = "#103e44","#a7421c"
    slide = data["slides"][scene]
    plan = slide.get("plan") or {}
    if layout_for(slide,problem)!="trees" or plan.get("diagram"):
        return (0,263,0)
    if not slide.get("appearance",{}).get("showIllustrations",True):
        return state
    captions = caption_chunks(slide["script"])
    if stop_before_last:
        captions = captions[:-1]
    cursor = 0
    for caption in captions:
        ending = slide["script"].index(caption,cursor)+len(caption)
        stage = tree_stage(slide,caption,cursor)
        reading = re.search("读题|读懂|题目",slide["title"])
        cue = re.search(r"全长|步道长|路长|长度|"+str(problem[0])+r"\s*米",slide["script"])
        if scene!=0 or cue is None or ending>cue.start():
            state = animate_path(background.copy(),problem,style,ink,accent,"line" if reading else stage,1,0,state)
        cursor = ending
    return state


def canvas_layers(data,scene):
    pages = data["canvas"]["pages"]
    role = "cover" if scene == 0 else "last" if scene+1 == len(data["slides"]) else "body"
    return pages.get(str(scene+1),pages.get(role,pages["body"]))


@lru_cache(maxsize=96)
def layer_face(kind,size):
    if kind=="project":
        return font(size)
    return ImageFont.truetype(str(FONT_FILES[kind=="bold"]),size)


def canvas_content(slide,scene,layer):
    key = layer["field"]
    if key.startswith("var:"):
        return (slide.get("variables") or {}).get(key[4:],"")
    if key=="fixed":
        return layer["text"]
    if key=="number":
        return f"{scene+1:02}"
    return slide.get(key,"")


def layer_image(data,scene,l,focus=""):
    w,h = l["w"]*2,l["h"]*2
    slide = data["slides"][scene]
    key = l["field"]
    if key=="rect":
        return Image.new("RGBA",(w,h),l["color"])
    img=Image.new("RGBA",(w,h))
    if key in ("image","logo","artwork"):
        original=data["_artwork"].get(l.get("asset") or slide.get("image"))
        if original is None:
            return None
        if l.get("fit")=="cover":
            return ImageOps.fit(original,(w,h),Image.Resampling.LANCZOS)
        if l.get("fit")=="fill":
            return original.resize((w,h),Image.Resampling.LANCZOS)
        pic=ImageOps.contain(original,(w,h),Image.Resampling.LANCZOS)
        img.paste(pic,((w-pic.width)//2,(h-pic.height)//2))
        return img
    text=canvas_content(slide,scene,l)
    if not text:
        return None
    for size in range(l["size"]*2,19,-2):
        face=layer_face(l["font"],size)
        lines=wrapped(text,face,w)
        dy=round(size*1.34)
        if len(lines)*dy<=h and all(face.getlength(line)<=w for line in lines):
            break
    else:
        raise LessonLayoutError("Text exceeds the bound field")
    d=ImageDraw.Draw(img)
    start=(h-dy*len(lines))//2
    offset=0
    begin=text.replace("\n","").find(focus) if focus and key=="visual" else -1
    for n,line in enumerate(lines):
        x=(w-face.getlength(line))*{"left":0,"center":.5,"right":1}[l["align"]]
        d.text((x,start+n*dy+round(size*.12)),line,font=face,fill=l["color"],anchor="lt")
        a,b=max(0,begin-offset),min(len(line),begin+len(focus)-offset)
        if begin>=0 and a<b:
            bottom=start+(n+1)*dy-4
            d.line((x+face.getlength(line[:a]),bottom,x+face.getlength(line[:b]),bottom),
                   fill=data.get("theme",{}).get("accent","#5046db"),width=5)
        offset+=len(line)
    return img


def fixed_frame(data,scene,caption,t=None,focus=""):
    if data.get("_canvas_scene")!=(scene,focus):
        data["_canvas_scene"]=(scene,focus)
        data["_layers"]=[(l,layer_image(data,scene,l,focus)) for l in canvas_layers(data,scene)]
    image=Image.new("RGB",(W,H),data.get("theme",{}).get("bg","#ffffff"))
    for l,pic in data["_layers"]:
        if pic is None:
            continue
        opacity,shift=1,0
        if t is not None:
            if not l["start"]<=t<=l["end"]:
                continue
            a=min(1,(t-l["start"])/5)
            b=min(1,(l["end"]-t)/5)
            opacity=min(a if l["enter"]!="none" else 1,b if l["exit"]!="none" else 1)
            shift=round(32*((1-a if l["enter"]=="rise" else 0)-(1-b if l["exit"]=="rise" else 0)))
        mask=pic.getchannel("A")
        if opacity<1:
            mask=mask.point(lambda p:round(p*opacity))
        image.paste(pic,(2*l["x"],2*l["y"]+shift),mask)
    d=ImageDraw.Draw(image)
    half=min(840,max(180,round(font(43,True).getlength(caption)/2+60)))
    d.rounded_rectangle((960-half,894,960+half,1006),22,fill="#172036")
    block(d,(1000-half,906,2*half-80,88),caption,"#ffffff",43)
    return image


def canvas_frames(data,segments,timing,fps):
    durations=[0]*len(data["slides"])
    for (scene,_),n in zip(segments,timing):
        durations[scene]+=n
    elapsed=[0]*len(durations)
    cursors=[0]*len(durations)
    focus=""
    for (scene,caption),n in zip(segments,timing):
        if not elapsed[scene]:
            focus=""
        slide=data["slides"][scene]
        start=slide["script"].index(caption,cursors[scene])
        cursors[scene]=start+len(caption)
        triggers={}
        if data.get("motion")!="static":
            for cue in (slide.get("plan") or {}).get("cues",[]):
                at=slide["script"].find(cue["at"])
                if start<=at<cursors[scene]:
                    triggers[min(n-1,round(caption_offset(data,scene,start,caption,at,n,fps)))]=cue["focus"]
        previous=None
        layers=canvas_layers(data,scene)
        for i in range(n):
            t=None if data.get("motion")=="static" else 100*(elapsed[scene]+i)/max(1,durations[scene]-1)
            delta=100/max(1,durations[scene]-1)
            if i in triggers:
                focus=triggers[i]
                previous=None
            if previous is None or (t is not None and any(
                    l["start"]<=t<=l["start"]+5+delta or l["end"]-5<=t<=l["end"]+delta for l in layers)):
                previous=fixed_frame(data,scene,caption,t,focus)
            yield previous
        elapsed[scene]+=n


def movie_frames(data,background,segments,timing,problem,fps):
    # Keep the poster frame free of captions, rulers and teaching overlays.
    for _ in range(opening_frames(fps,data.get("introSeconds",.8))):
        yield background
    if data.get("canvas"):
        yield from canvas_frames(data,segments,timing,fps)
        return
    durations = [0]*len(data["slides"])
    for (scene,_),length in zip(segments,timing):
        durations[scene] += length
    style = data.get("style","board")
    theme = data.get("theme",{})
    ink,accent = theme.get("ink",COLORS["chalk"]),theme.get("accent",COLORS["highlight"])
    if style=="garden":
        ink,accent = "#103e44","#a7421c"
    path_state = (0,263,0)
    if problem and "clip" in data:
        for scene in range(data["clip"]):
            path_state = tree_at_page_end(data,scene,background,problem,path_state)
    schedules = diagram_schedule(data,segments,timing,fps)
    frame = elapsed = cursor = 0
    prev = None
    for index,((scene,caption),count) in enumerate(zip(segments,timing)):
        first = index==0 or segments[index-1][0]!=scene
        if first:
            elapsed = cursor = 0
        slide = data["slides"][scene]
        if data.get("motion")=="static":
            still = render_frame(background,data,scene,caption,1,1,problem,"finish","")
            for _ in range(count):
                yield still
            continue
        script = slide["script"]
        start = script.index(caption,cursor)
        end = start+len(caption)
        layout = layout_for(slide,problem)
        composed = None if slide.get("image") else (slide.get("plan") or {}).get("diagram")
        tree = layout=="trees" and not composed
        stage = tree_stage(slide,caption,cursor)
        waiting_for_length = False
        if tree and scene == 0:
            cue = re.search(r"全长|步道长|路长|长度|"+str(problem[0])+r"\s*米",script)
            waiting_for_length = cue is not None and end <= cue.start()
        if tree and re.search("读题|读懂|题目",slide["title"]):
            stage = "line"
        if not tree:
            path_state = (0,263,0)
        cues = (slide.get("plan") or {}).get("cues",[])
        positions = [(script.index(c["at"]),c["focus"]) for c in cues]
        cuts = {0,count}
        for at,_ in positions:
            if start<=at<end:
                cuts.add(math.ceil(caption_offset(data,scene,start,caption,at,count,fps)))
        fractions = []
        diagram = None if composed or slide.get("image") else lesson_array(data,scene)
        count_cues = []
        if diagram:
            rows,cols,vertical,_ = diagram
            groups = cols if vertical else rows
            ordinal = "一二三四五六七八九十"
            unit = "列" if vertical else "[行排]"
            for cue in re.finditer(r"第\s*([1-9]|1[012]|[一二三四五六七八九十]|十一|十二)\s*"+unit,script):
                value = cue[1]
                group = int(value) if value.isascii() else ordinal.index(value)+1 if len(value)==1 else 10+ordinal.index(value[1])+1
                if 1<=group<=groups:
                    count_cues.append((cue.start(),group))
                    if start<cue.start()<end:
                        cuts.add(math.ceil(caption_offset(data,scene,start,caption,cue.start(),count,fps)))
            if not count_cues:
                fractions = [i/groups for i in range(1,groups)]
        elif (data.get("_animal_facts") is not None or (slide.get("plan") or {}).get("assets")):
            fractions = [.68]
        elif layout=="formula":
            fractions = [.35]
        elif tree and re.search("[=＝]",slide["visual"]):
            fractions = [.68]
        elif layout=="steps":
            parts = re.findall(r"[^，。；、！？\n]+",slide["visual"])
            fractions = [i/(len(parts)+1) for i in range(1,len(parts))]
        elif not tree:
            fractions = [i/24 for i in range(1,18)]
        for f in fractions:
            delta = math.ceil(durations[scene]*f)-elapsed
            if 0<delta<count:
                cuts.add(delta)
        ordered = sorted(cuts)
        for a,b in zip(ordered,ordered[1:]):
            def spoken(at):
                return at<start or (at<end and caption_offset(data,scene,start,caption,at,count,fps)<=a)
            focus = next((word for at,word in reversed(positions) if spoken(at)),"")
            progress = (elapsed+a)/durations[scene]
            if count_cues:
                active = next((group for at,group in reversed(count_cues) if spoken(at)),1)
                progress = (active-.5)/groups
            base = render_frame(background,data,scene,caption,1,progress,problem,None,focus)
            if waiting_for_length:
                # The opening question may precede the actual numerical conditions.
                box = (160,320,1760,505)
                base.paste(background.crop(box),box)
            # Cache static artwork. Only changed regions need a reveal or dissolve.
            before = prev if prev is not None else background
            transition = min(b-a,10)
            for k in range(a,b):
                age = k-a
                image = base.copy()
                if age<transition-1 and not (first and not a) and not positions:
                    f = smooth((age+1)/transition)
                    box = (160,320,1760,505 if tree else 833)
                    image.paste(Image.blend(before.crop(box),base.crop(box),f),box)
                if composed and slide.get("appearance",{}).get("showIllustrations",True):
                    draw_diagram(image,composed,frame/fps,schedules[scene])
                elif waiting_for_length:
                    next_state = path_state
                    if style=="garden":
                        guide(ImageDraw.Draw(image),263,604,frame/fps)
                elif tree:
                    next_state = path_state
                    if slide.get("appearance",{}).get("showIllustrations",True):
                        next_state = animate_path(image,problem,style,ink,accent,stage,k/max(1,count-1),frame/fps,path_state)
                yield image
                frame += 1
            prev = base
        if tree:
            path_state = next_state
        cursor = end
        elapsed += count



def layout_for(item,problem):
    if item.get("image"):
        return "text"
    layout = (item.get("plan") or {}).get("layout")
    if layout and layout!="auto":
        return "text" if layout == "trees" and not problem else layout
    if problem and re.search(r"植树|间隔|起点|终点|两端|棵|步道|线段",item["title"]+item["visual"]):
        return "trees"
    if re.search(r"\d\s*[+×÷−=/]",item["visual"]):
        return "formula"
    return "text"


def tree_stage(item,caption,prior):
    if re.search("起点已经|出发前|起点的那|加上起点",caption):
        return "extra"
    if re.search("画一条线段|先画",caption):
        return "line"
    if "第一棵" in caption:
        return "first"
    if re.search("第二棵|只有一个间隔",caption):
        return "second"
    if re.search("一直|继续|画到终点",caption):
        return "grow"
    if re.search("多少个间隔|数一数|算出间隔",caption):
        return "count"
    if re.search("读题|读懂|题目",item["title"]):
        return "line" if not prior else "first"
    return "all"


ILLUSTRATIONS = {"chicken":"鸡", "rabbit":"兔", "tree":"树", "book":"书", "apple":"苹果", "ball":"球", "clock":"时钟", "drop":"水滴", "magnet":"磁铁", "leaf":"叶片", "pencil":"铅笔", "cake":"蛋糕", "sun":"太阳","car":"汽车","train":"火车","tunnel":"隧道","cloud":"云","ruler":"直尺"}


@lru_cache(maxsize=16)
def illustration(kind):
    image = Image.new("RGBA",(210,180))
    d = ImageDraw.Draw(image)
    if kind == "chicken":
        d.ellipse((32,156,177,171),fill="#eddcbf")
        d.ellipse((25,91,64,124),fill="#f2b94e")
        d.rounded_rectangle((74,139,89,162),7,fill="#e49b44")
        d.rounded_rectangle((118,139,133,162),7,fill="#e49b44")
        d.ellipse((41,72,169,153),fill="#f6bc54")
        d.ellipse((47,64,163,143),fill="#ffd778")
        for x,y,r in [(83,40,12),(102,32,15),(123,41,12)]:
            d.ellipse((x-r,y-r,x+r,y+r+11),fill="#ef836b")
        d.ellipse((60,45,151,121),fill="#ffe391")
        d.ellipse((45,101,82,126),fill="#f6bc54")
        d.ellipse((127,101,164,126),fill="#f6bc54")
        d.ellipse((71,88,87,97),fill="#f5a886")
        d.ellipse((125,88,141,97),fill="#f5a886")
        for x in (88,124):
            d.ellipse((x-5,74,x+5,86),fill="#5a4032")
            d.ellipse((x-2,75,x+1,78),fill="#fff9e9")
        d.polygon([(96,89),(115,89),(105,101)],fill="#e99845")
        d.ellipse((96,86,115,94),fill="#f5a64b")
    elif kind == "rabbit":
        d.ellipse((31,156,180,171),fill="#e5dce9")
        d.ellipse((139,114,168,143),fill="#f4edf8")
        d.ellipse((53,99,151,154),fill="#d8c6e8")
        d.ellipse((76,108,127,153),fill="#f5ecf9")
        d.ellipse((54,139,90,161),fill="#e8d9f1")
        d.ellipse((114,139,150,161),fill="#e8d9f1")
        for x,y in [(66,14),(107,9)]:
            d.rounded_rectangle((x,y,x+32,y+75),16,fill="#d8c6e8")
            d.rounded_rectangle((x+8,y+9,x+24,y+60),8,fill="#f5c5d5")
        d.ellipse((48,58,155,129),fill="#ede2f5")
        d.ellipse((62,99,80,108),fill="#f2b6cb")
        d.ellipse((124,99,142,108),fill="#f2b6cb")
        for x in (83,121):
            d.ellipse((x-5,85,x+5,97),fill="#57475f")
            d.ellipse((x-2,86,x+1,89),fill="#fffafd")
        d.rounded_rectangle((97,99,108,106),4,fill="#d58ba9")
        d.arc((92,101,103,114),9,165,fill="#9c6883",width=2)
        d.arc((102,101,113,114),15,171,fill="#9c6883",width=2)
    elif kind == "tree":
        orchard_tree(d,105,154,1)
    elif kind == "book":
        d.rounded_rectangle((25,36,185,150),16,fill="#769cce")
        for x in (36,104):
            d.rounded_rectangle((x,43,x+69,133),11,fill="#fff2d7")
            for y,l in [(68,42),(83,38),(98,30)]:
                d.rounded_rectangle((x+12,y,x+12+l,y+5),3,fill="#c5a98e")
        d.polygon([(145,44),(159,44),(159,92),(152,84),(145,92)],fill="#ef9f9d")
    elif kind == "apple":
        d.line((105,70,112,29),fill="#815a41",width=8)
        d.ellipse((108,36,155,59),fill="#82b783")
        d.ellipse((46,57,123,147),fill="#ed8b85")
        d.ellipse((86,57,163,147),fill="#ed8b85")
        d.ellipse((59,69,77,93),fill="#ffc2b2")
    elif kind in ("ball","clock","sun"):
        if kind=="sun":
            for i in range(8):
                a = i*math.pi/4
                x,y = 105+74*math.cos(a),90+74*math.sin(a)
                d.ellipse((x-7,y-7,x+7,y+7),fill="#efd17e")
        d.ellipse((48,33,162,147),fill="#f8d880" if kind!="clock" else "#87add4")
        if kind=="clock":
            d.ellipse((60,45,150,135),fill="#fff6dc")
            for i in range(12):
                angle = math.tau*i/12
                x,y = 105+36*math.cos(angle),90+36*math.sin(angle)
                d.ellipse((x-2,y-2,x+2,y+2),fill="#466984")
            d.line((105,64,105,90,124,101),fill="#466984",width=6)
        elif kind=="ball":
            d.arc((66,33,151,146),68,278,fill="#e79667",width=8)
            d.arc((48,54,161,118),0,177,fill="#e79667",width=8)
        else:
            for x in (86,124):
                d.ellipse((x-4,83,x+4,93),fill="#68523d")
            d.arc((97,88,113,105),10,170,fill="#916047",width=3)
    elif kind == "drop":
        d.polygon([(105,20),(63,86),(147,86)],fill="#8fc7e7")
        d.ellipse((58,62,152,151),fill="#8fc7e7")
        d.ellipse((73,76,87,108),fill="#d9f2ff")
    elif kind == "magnet":
        d.arc((50,28,160,145),0,180,fill="#e8959b",width=23)
        d.rounded_rectangle((50,32,72,92),5,fill="#e8959b")
        d.rounded_rectangle((138,32,160,92),5,fill="#e8959b")
        for x in (50,138):
            d.rounded_rectangle((x,31,x+22,53),5,fill="#88a7d1")
    elif kind == "leaf":
        d.ellipse((46,47,157,130),fill="#9fc58b")
        d.ellipse((88,32,161,99),fill="#9fc58b")
        d.line((51,138,133,62),fill="#5e9b69",width=6)
        d.line((87,104,79,77),fill="#5e9b69",width=4)
        d.line((105,87,136,91),fill="#5e9b69",width=4)
    elif kind == "pencil":
        d.rounded_rectangle((84,25,124,145),10,fill="#f4cc79")
        d.rounded_rectangle((84,25,124,57),9,fill="#eea0ad")
        d.rectangle((84,49,124,63),fill="#9fbbd7")
        d.polygon([(84,137),(124,137),(104,160)],fill="#dba986")
        d.polygon([(97,152),(111,152),(104,162)],fill="#6a5762")
    elif kind == "cake":
        d.ellipse((35,133,175,155),fill="#d8d9ef")
        d.rounded_rectangle((47,68,163,143),14,fill="#edbd89")
        d.rectangle((47,102,163,114),fill="#fff0d7")
        d.ellipse((47,58,163,100),fill="#f2acb5")
        d.ellipse((92,49,114,74),fill="#e98193")
    elif kind in ("car","train"):
        color = "#e79373" if kind=="car" else "#75aab4"
        if kind=="car":
            d.rounded_rectangle((55,64,150,119),23,fill=color)
            d.rounded_rectangle((73,73,130,101),10,fill="#f6f7e6")
        else:
            d.rounded_rectangle((94,52,164,118),12,fill=color)
            d.rounded_rectangle((108,63,152,90),8,fill="#edf6eb")
            d.rounded_rectangle((44,61,62,102),5,fill="#ba755e")
        d.rounded_rectangle((26,94,182,138),16,fill=color)
        for x in (59,145):
            d.ellipse((x-13,124,x+13,151),fill="#55647e")
            d.ellipse((x-5,132,x+5,142),fill="#eaf1ec")
    elif kind=="tunnel":
        d.rounded_rectangle((28,40,182,147),48,fill="#82a69d")
        d.rounded_rectangle((65,63,145,149),37,fill="#536b7b")
        d.rectangle((65,106,145,148),fill="#536b7b")
        d.rounded_rectangle((18,142,193,157),6,fill="#c1c1a1")
    elif kind=="cloud":
        for x,y,r in [(54,94,27),(92,73,39),(138,82,32),(163,101,23)]:
            d.ellipse((x-r,y-r,x+r,y+r),fill="#b8cce5")
        d.rounded_rectangle((30,94,185,126),16,fill="#b8cce5")
        d.arc((61,41,120,97),200,315,fill="#eaf3fd",width=4)
    elif kind=="ruler":
        d.rounded_rectangle((20,70,190,114),9,fill="#f1ce8d")
        for i in range(13):
            x = 32+i*12
            d.line((x,72,x,94 if i%3==0 else 86),fill="#96744d",width=2)
    return image


def animal_facts(source):
    if not re.search(r"鸡兔同笼|鸡和兔|鸡.{0,4}兔.{0,15}笼",source):
        return None
    heads = re.search(r"(?:一共|共有|共|总共)\s*(\d+)\s*只(?!\s*脚)|(?:共|有)\s*(\d+)\s*个头",source)
    feet = re.search(r"(\d+)\s*(?:只|条)\s*(?:脚|腿)",source)
    if heads and feet:
        total = int(heads[1] or heads[2])
        legs = int(feet[1])
        if 0 < total and 2*total <= legs <= 4*total and legs%2==0:
            return total,legs
    return ()


def draw_scene_assets(image,assets,facts,item,progress,ink,accent):
    d = ImageDraw.Draw(image)
    animal_scene = assets == ("chicken","rabbit")
    context = item["title"] + item["visual"]
    labels = [ILLUSTRATIONS[asset] for asset in assets]
    if animal_scene:
        labels = ["鸡 · 2 只脚","兔 · 4 只脚"]
        if facts:
            total,legs = facts
            rabbits = (legs-2*total)//2
            if re.search(r"全是鸡|都是鸡|假设.{0,4}鸡",context):
                labels = [f"假设 {total} 只全是鸡","暂按 0 只兔计算"]
            elif re.search(r"相差|多出|换成|替换",context):
                labels = ["每换出 1 只鸡","每换入 1 只兔，多 2 只脚"]
            elif progress>=.68 and re.search(r"验算|求答案|各有多少|兔\s*\d+\s*只|鸡\s*\d+\s*只",context) and not re.search("读题|读懂|题目",item["title"]):
                labels = [f"鸡 {total-rabbits} 只",f"兔 {rabbits} 只"]
    appearance = item.get("appearance",{})
    arrangement = appearance.get("arrangement","row")
    side = arrangement in ("left","right")
    size = {"small":.76,"normal":1,"large":1.22}[appearance.get("illustrationSize","normal")]
    if not side and animal_scene and re.search(r"相差|多出|换成|替换",context):
        d.line((935,647,981,647),fill=accent,width=8)
        d.polygon([(979,629),(999,647),(979,665)],fill=accent)
    for i,(asset,label) in enumerate(zip(assets,labels)):
        x = 585+i*750 if len(assets)==2 else 960
        y = 508
        half_width, height = 334,296
        if side:
            x = 555 if arrangement=="left" else 1365
            y = 345+i*238 if len(assets)==2 else 430
            half_width,height = 302,218 if len(assets)==2 else 296
        palettes = {
            "chicken":("#fff4d8","#ebd4a5"), "rabbit":("#f4ecf8","#e0d2e9"),
            "drop":("#eaf6fd","#cadff0"), "magnet":("#f4ecf8","#e0d2e9"),
            "book":("#eaf2fc","#cddff2"), "leaf":("#eef6e8","#d6e5cc"),
            "apple":("#fbefeb","#efd7cf"), "cake":("#fbefeb","#efd7cf"),
        }
        background, border = palettes.get(asset,("#fff4d8","#ebd4a5"))
        d.rounded_rectangle((x-half_width,y+7,x+half_width,y+height+9),40,fill="#e9dfd0")
        d.rounded_rectangle((x-half_width,y,x+half_width,y+height),40,fill=background,outline=border,width=2)
        icon_height = round((height-60)*.89*size)
        icon = illustration(asset).resize((round(icon_height*210/180),icon_height),Image.Resampling.LANCZOS)
        image.paste(icon,(x-icon.width//2,round(y+(height-42-icon_height)/2)),icon)
        d.text((x,y+height-37),label,fill="#332e28",font=font(32 if side else 38,True),anchor="mm")



def infer_assets(item):
    text = item["title"] + " " + item["visual"] + " " + item.get("direction","")
    terms = {"drop":"水滴|蒸发|凝结|水循环", "magnet":"磁铁|磁极", "leaf":"叶片|叶子|光合作用",
             "book":"书页|阅读方法|读书|读完故事|合上书", "pencil":"铅笔", "apple":"苹果",
             "cake":"蛋糕", "clock":"时钟|钟表", "sun":"太阳", "ball":"皮球|篮球", "tree":"树木|树苗", "car":"汽车", "train":"火车",
             "tunnel":"隧道", "cloud":"形成云|云朵", "ruler":"直尺"}
    return tuple(asset for asset,pattern in terms.items() if re.search(pattern,text))[:2]


def array_diagram(item,previous=None):
    plan = item.get("plan") or {}
    text = item["title"] + "\n" + item["visual"] + "\n" + item.get("direction","")
    if not re.search(r"阵列|方阵|每行|每排|每列|横着数|竖着数|排成",text) and plan.get("layout")!="array":
        return None
    vertical = bool(re.search(r"竖着数|按列|逐列|每列",text))
    digits = r"(\d{1,3}|[一二两三四五六七八九十]{1,3})"
    def number(pattern):
        match = re.search(pattern,text)
        if not match:
            return None
        token = match[1]
        if token.isascii():
            return int(token)
        values = dict(zip("一二两三四五六七八九", [1,2,2,3,4,5,6,7,8,9]))
        if "十" in token:
            left,right = token.split("十",1)
            return values.get(left,1)*10+values.get(right,0)
        return values.get(token)
    rows = number(r"每列\s*"+digits) or number(digits+r"\s*(?:行|排)")
    cols = number(r"每[行排]\s*"+digits) or number(digits+r"\s*列")
    config = plan.get("array") or {}
    if previous and re.search(r"同一|刚才|这个|换.{0,3}方向|横着数|竖着数|按[行列]|逐[行列]",text):
        old_rows,old_cols,_,old_asset = previous
        config = {"rows":old_rows,"columns":old_cols,"asset":old_asset,**config}
    rows = rows if rows is not None else config.get("rows")
    cols = cols if cols is not None else config.get("columns")
    if not rows or not cols or not (1<=rows<=12 and 1<=cols<=12):
        return None
    if not re.search(r"横着数|按行|逐行|每行|竖着数|按列|逐列|每列",text):
        vertical = config.get("direction")=="columns"
    asset = next(iter(infer_assets(item)),None) or config.get("asset") or next(iter(plan.get("assets") or ()),None)
    return rows,cols,vertical,asset


def lesson_array(data,scene):
    diagrams = data.get("_arrays")
    if diagrams is not None:
        return diagrams[scene]
    return array_diagram(data["slides"][scene])


def draw_array(image,diagram,progress,ink,accent):
    rows,cols,vertical,asset = diagram
    group_count,group_size = (cols,rows) if vertical else (rows,cols)
    active = min(group_count-1,int(progress*group_count))
    d = ImageDraw.Draw(image)
    d.rounded_rectangle((205,503,1715,824),29,fill="#fff9eb",outline="#e8d8bd",width=2)
    spacing = min(84,875//cols,267//rows)
    item_size = min(77,spacing-5)
    left = 678-cols*spacing/2
    top = 661-rows*spacing/2
    if vertical:
        x = left+active*spacing
        box = (x+3,top-3,x+spacing-3,top+rows*spacing+3)
    else:
        y = top+active*spacing
        box = (left-3,y+3,left+cols*spacing+3,y+spacing-3)
    d.rounded_rectangle(box,12,fill="#fbe0a2",outline=accent,width=2)
    sprite = None
    if asset in ILLUSTRATIONS:
        sprite = illustration(asset).resize((item_size,item_size),Image.Resampling.LANCZOS)
    for row in range(rows):
        for col in range(cols):
            x,y = left+(col+.5)*spacing,top+(row+.5)*spacing
            if sprite:
                image.paste(sprite,(round(x-item_size/2),round(y-item_size/2)),sprite)
            else:
                radius = max(4,item_size//3)
                d.ellipse((x-radius,y-radius,x+radius,y+radius),fill=accent)
    direction = "列" if vertical else "行"
    # Keep both the group being counted and the accumulated quantity visible.
    for y,label,size,color in [
        (570,f"按{direction}数 · 第 {active+1} {direction}",37,"#42372e"),
        (648,f"{active+1} × {group_size} = {(active+1)*group_size}",63,"#a14224"),
        (744,f"每{direction} {group_size} 个，共 {group_count} {direction}",32,"#42372e")
    ]:
        d.text((1100,y),label,font=font(size,True),fill=color,anchor="lm")



@lru_cache(maxsize=96)
def diagram_sprite(asset,size):
    if asset in ("dot","square","triangle","line"):
        sprite = Image.new("RGBA",(size,size))
        draw = ImageDraw.Draw(sprite)
        box = (size*.18,size*.18,size*.82,size*.82)
        if asset=="dot":
            draw.ellipse(box,fill="#db8e69")
        elif asset=="square":
            draw.rounded_rectangle(box,max(1,size//9),fill="#7db2bc")
        elif asset=="triangle":
            draw.polygon([(size*.5,size*.14),(size*.18,size*.82),(size*.82,size*.82)],fill="#d9a65c")
        else:
            draw.line((size*.12,size*.5,size*.88,size*.5),fill="#8461a0",width=max(2,size//10))
        return sprite
    return illustration(asset).resize((size,size),Image.Resampling.LANCZOS)


def caption_offset(data,scene,caption_start,caption,position,count,fps):
    boundaries = data.get("_words",{}).get((scene,caption_start),[])
    relative = max(0,position-caption_start)
    if boundaries:
        word = next(((index,offset) for index,offset in reversed(boundaries) if index<=relative),boundaries[0])
        return min(count-1,round(word[1]*fps))
    return relative*count/max(1,len(caption))


def speech_groups(segments,slides):
    for scene,items in groupby(segments,key=lambda item:item[0]):
        script = slides[scene]["script"]
        captions = []
        cursor = 0
        for _,caption in items:
            start = script.index(caption,cursor)
            end = start+len(caption)
            if captions and ("\n" in script[cursor:start] or
                             re.search(r'[。！？；.!?;][”’）)\]】"]*$',captions[-1][1]) or
                             end-captions[0][0]>240):
                yield scene,script[captions[0][0]:cursor],captions
                captions = []
            captions.append((start,caption))
            cursor = end
        if captions:
            yield scene,script[captions[0][0]:cursor],captions


def word_boundaries(metadata,text):
    words = []
    cursor = 0
    for line in metadata.read_text(encoding="utf8").splitlines():
        try:
            entry = json.loads(line)
            word, offset = entry.get("text",""), entry.get("offset")
            at = text.find(word,cursor) if word else -1
            if at>=0 and isinstance(offset,(int,float)):
                words.append((at,offset/10_000_000))
                cursor = at+len(word)
        except (ValueError,AttributeError):
            continue
    return words


def write_narration(root,audio_path,groups,fps,opening):
    positions = {}
    timing = []
    samples_per_frame = 24000//fps
    with wave.open(str(audio_path),"wb") as audio:
        audio.setparams((1,2,24000,0,"NONE","not compressed"))
        audio.writeframes(bytes(opening*samples_per_frame*2))
        for index,(scene,text,captions) in enumerate(groups):
            words = word_boundaries(root/f"voice-{index}.json",text)
            with wave.open(str(root/f"voice-{index}.wav"),"rb") as spoken:
                samples = spoken.getnframes()
                audio.writeframes(spoken.readframes(samples))
            frames = max(12,len(captions),math.ceil(samples/samples_per_frame+.10*fps))
            starts = [0]
            origin = captions[0][0]
            for start,caption in captions[1:]:
                relative = start-origin
                matched = next((seconds for at,seconds in words if relative<=at<relative+len(caption)),None)
                estimate = relative*samples/(len(text)*samples_per_frame) if matched is None else matched*fps
                starts.append(min(frames-len(captions)+len(starts),max(starts[-1]+1,round(estimate))))
            for (start,caption),begin,end in zip(captions,starts,starts[1:]+[frames]):
                relative = start-origin
                positions[scene,start] = [(at-relative,max(0,seconds-begin/fps))
                                          for at,seconds in words if relative<=at<relative+len(caption)]
                timing.append(end-begin)
            audio.writeframes(bytes((frames*samples_per_frame-samples)*2))
    return timing,positions


def diagram_schedule(data,segments,timing,fps):
    schedules = [{} for _ in data["slides"]]
    frame = 0
    previous = -1
    cursor = 0
    for (scene,caption),count in zip(segments,timing):
        if scene!=previous:
            cursor = 0
            previous = scene
        slide = data["slides"][scene]
        script = slide["script"]
        start = script.index(caption,cursor)
        end = start+len(caption)
        diagram = (slide.get("plan") or {}).get("diagram")
        if diagram:
            for index,action in enumerate(diagram["actions"]):
                at = script.index(action["at"])
                if cursor<=at<end:
                    offset = caption_offset(data,scene,start,caption,at,count,fps)
                    schedules[scene][index] = (frame+offset)/fps
        cursor = end
        frame += count
    return schedules


def draw_diagram(image,diagram,seconds,schedule):
    d = ImageDraw.Draw(image)
    d.rounded_rectangle((205,480,1715,823),31,fill="#fff9ed",outline="#e9ddc2",width=2)
    groups = {obj["id"]:{**obj,"emphasis":False} for obj in diagram["groups"]}
    camera_x,camera_y,zoom = 50,50,1.0
    for index,action in enumerate(diagram["actions"]):
        when = schedule.get(index,math.inf) if schedule is not None else 0
        if seconds<when:
            continue
        group = groups[action["target"]]
        effect = action["effect"]
        if effect=="move":
            amount = smooth((seconds-when)/.42)
            for axis in ("x","y"):
                group[axis] += (action[axis]-group[axis])*amount
        elif effect=="rotate":
            amount = smooth((seconds-when)/.5)
            angle = group.get("angle",0)
            group["angle"] = angle+(action["degrees"]-angle)*amount
        elif effect in ("zoom","resetCamera"):
            amount = smooth((seconds-when)/.6)
            x,y,scale = (group["x"],group["y"],action["scale"]) if effect=="zoom" else (50,50,1.0)
            camera_x += (x-camera_x)*amount
            camera_y += (y-camera_y)*amount
            zoom += (scale-zoom)*amount
        elif effect=="highlight":
            for other in groups.values():
                other["emphasis"] = other is group
        else:
            group["hidden"] = effect=="hide"

    def position(group):
        return 280+group["x"]*13.6,526+group["y"]*2.42

    for link in diagram["links"]:
        source,target = groups[link["from"]],groups[link["to"]]
        if source.get("hidden") or target.get("hidden"):
            continue
        x,y = position(source)
        ex,ey = position(target)
        distance = math.hypot(ex-x,ey-y)
        if distance<65:
            continue
        dx,dy = (ex-x)/distance,(ey-y)/distance
        margin = min(100,distance/3)
        x,y = x+dx*margin,y+dy*margin
        ex,ey = ex-dx*margin,ey-dy*margin
        d.line((x,y,ex,ey),fill="#9c5942",width=5)
        d.polygon([(ex,ey),(ex-15*dx-8*dy,ey-15*dy+8*dx),
                   (ex-15*dx+8*dy,ey-15*dy-8*dx)],fill="#9c5942")

    for group in groups.values():
        if group.get("hidden"):
            continue
        x,y = position(group)
        rows,cols = group["rows"],group["columns"]
        size = min(66,280//cols,145//rows)
        width,height = cols*size,rows*size
        x = min(1688-width/2,max(232+width/2,x))
        y = min(770-height/2,max(506+height/2,y))
        left,top = x-width/2,y-height/2
        if group["emphasis"]:
            d.rounded_rectangle((left-11,top-8,left+width+11,top+height+8),
                                14,fill="#f9dfa3",outline="#d39253",width=3)
        sprite = diagram_sprite(group["asset"],size)
        if group.get("angle"):
            sprite = sprite.rotate(-group["angle"],resample=Image.Resampling.BICUBIC)
        for row in range(rows):
            for col in range(cols):
                image.paste(sprite,(round(left+col*size),round(top+row*size)),sprite)
        if group.get("label"):
            d.text((x,top+height+11),group["label"],font=font(25,True),fill="#42372e",anchor="mt")


    if zoom>1.001:
        x0,y0,x1,y1 = 218,491,1702,812
        width,height = (x1-x0)/zoom,(y1-y0)/zoom
        cx = x0+(x1-x0)*camera_x/100
        cy = y0+(y1-y0)*camera_y/100
        x = max(x0,min(cx-width/2,x1-width))
        y = max(y0,min(cy-height/2,y1-height))
        region = image.crop((round(x),round(y),round(x+width),round(y+height)))
        image.paste(region.resize((x1-x0,y1-y0),Image.Resampling.BILINEAR),(x0,y0))


def page_palette(background,palette):
    tone = {"warm":"#ffca85","cool":"#9ac8ff","pastel":"#ebc9ec"}.get(palette)
    if tone is None:
        return background
    return Image.blend(background,Image.new("RGB",background.size,tone),.22)


def render_frame(background,data,scene,caption,phase,progress,problem,stage,focus):
    item = data["slides"][scene]
    appearance = item.get("appearance",{})
    image = page_palette(background,appearance.get("palette")).copy()
    d = ImageDraw.Draw(image)
    style = data.get("style","board")
    theme = data.get("theme",{})
    ink = theme.get("ink",COLORS["chalk"])
    accent = theme.get("accent",COLORS["highlight"])
    title = data["title"]
    visual = item["visual"].strip().replace("\r","")
    layout = layout_for(item,problem)
    center = item.get("centered",False)
    if style=="garden":
        ink,accent = "#103e44","#a7421c"
    top = 124 if style=="board" else 96
    if len(title)>58:
        title = title[:57]+"…"
    if title == item["title"]:
        title = "课堂讲解"
    d.rounded_rectangle((205,top+14,281,top+69),16,fill=accent)
    d.text((243,top+41),f"{scene+1:02}",font=font(31,True),fill="#21483a" if style=="board" else "#ffffff",anchor="mm")
    block(d,(306,top,1040,85),title,ink,35,False)
    total = len(data["slides"])
    if 1 < total <= 12:
        for k in range(total):
            x = 1715-(total-k)*42
            d.rounded_rectangle((x,top+39,x+31,top+48),4,fill=accent if k<=scene else "#9badb1")
    elif total > 12:
        d.text((1705,top+44),f"{scene+1:02} / {total:02}",font=font(29,True),fill=ink,anchor="rm")
    block(d,(205,top+92,1500,118),item["title"],ink,79,center)
    parts = [x for x in re.findall(r"[^，。；、！？\n]+[，。；、！？]?",item["visual"]) if x.strip()]
    equation = re.fullmatch(r"(.+?)([=＝].+)",visual)
    facts = data.get("_animal_facts")
    assets = tuple((item.get("plan") or {}).get("assets") or infer_assets(item))
    if layout in ("compare","formula","steps"):
        assets = ()
    if facts is not None or layout=="animals":
        assets = ("chicken","rabbit")
    if "assets" in (item.get("plan") or {}):
        assets = tuple(item["plan"]["assets"])
    if not appearance.get("showIllustrations",True):
        assets = ()
    show_visual = appearance.get("showVisual",True)
    composed = (item.get("plan") or {}).get("diagram")
    diagram = lesson_array(data,scene)
    if item.get("image"):
        if show_visual:
            block(d,(205,320,1510,139),visual,ink,50,center,focus,accent)
        artwork = data.get("_artwork",{}).get(item["image"])
        if artwork is not None and appearance.get("showIllustrations",True):
            image.paste(artwork,(960-artwork.width//2,633-artwork.height//2),artwork)
    elif composed:
        if show_visual:
            block(d,(205,325,1510,145),visual,ink,49,center,focus,accent)
        if stage and appearance.get("showIllustrations",True):
            draw_diagram(image,composed,math.inf,None)
    elif diagram:
        if show_visual:
            block(d,(205,325,1510,166),visual,ink,49,center,focus,accent)
        if appearance.get("showIllustrations",True):
            draw_array(image,diagram,progress,ink,accent)
    elif assets and layout!="trees":
        shown = equation[1]+" = ?" if equation and progress<.68 else visual
        arrangement = appearance.get("arrangement","row")
        text_box = {"left":(918,350,790,414),"right":(210,350,790,414)}.get(arrangement,(205,335,1510,152))
        if show_visual:
            block(d,text_box,shown,ink,59,center,focus,accent)
        draw_scene_assets(image,assets,facts,item,progress,ink,accent)
    elif layout == "trees":
        result_hidden = equation and progress < .68
        shown = equation[1]+" = ?" if result_hidden else visual
        width = 1190 if style=="garden" else 1510
        if not show_visual:
            pass
        elif equation and style=="garden" and not center and len(shown)<25:
            d.rounded_rectangle((195,334,947,466),32,fill="#fff9e7")
            block(d,(220,344,702,116),shown,accent,64,True,focus,accent)
        else:
            block(d,((W-width)//2 if center else 205,340,width,160),shown,accent if equation else ink,65 if equation else 48,center,focus,accent)
        if stage and appearance.get("showIllustrations",True):
            animate_path(image,problem,style,ink,accent,stage,phase,0,(0,263,0))
    elif show_visual and layout in ("steps","compare") and 2 <= len(parts) <= 6:
        columns = 2 if layout == "compare" else len(parts)
        if columns == 2:
            half = (len(parts)+1)//2
            parts = ["".join(parts[:half]),"".join(parts[half:])]
        width = 1480/columns
        for i,part in enumerate(parts):
            x = 218+i*width
            if i and layout=="steps" and progress < i/(columns+1) and not (focus and focus in part):
                break
            part = part.strip().rstrip("，、；。") or part
            card = style=="editorial"
            if card:
                paper, shadow = [("#fff3dc","#e9daaf"),("#f1ebfa","#ded1ee"),("#eaf4ef","#caddd4")][i%3]
                d.rounded_rectangle((x,394,x+width-25,747),32,fill=shadow)
                d.rounded_rectangle((x,385,x+width-25,737),32,fill=paper)
            else:
                d.rounded_rectangle((x,398,x+width-22,720),25,outline=accent,width=3)
            ratio = re.search(r"([二三四五六七八九十])分之一",part)
            if ratio and card:
                n = "一二三四五六七八九十".index(ratio[1])+1
                cx=x+width/2-12
                for j in range(n):
                    d.pieslice((cx-79,424,cx+79,582),-90+j*360/n,-90+(j+1)*360/n,fill=(("#eaa475" if i==0 else "#ac94cf") if not j else "#e1dacd"),outline="white",width=4)
                block(d,(x+29,599,width-82,119),part,ink,39,True,focus,accent)
            else:
                block(d,(x+14,418,width-50,69),f"{i+1:02}",accent,35)
                block(d,(x+24,488,width-70,199),part,ink,46,True,focus,accent)
    elif show_visual and layout == "formula" and equation:
        block(d,(205,365,1510,192),equation[1],ink,88,True,focus,accent)
        if progress >= .35:
            block(d,(205,562,1510,175),equation[2],accent,86,True,focus,accent)
    elif show_visual:
        bottom = 577 if style == "garden" else 787
        block(d,(205,370,1510,bottom-370),visual,ink,62,center,focus,accent,min(1,.25+progress*1.45))
    light = style in ("garden","grid","editorial")
    paper = {"garden":"#fff9e9","grid":"#e0edf6","editorial":"#ffffff"}.get(style,"#142e37")
    cy = 899 if style in ("board","grid") else 933
    half = min(770,max(205,round(font(43,True).getlength(caption)/2+60)))
    if style=="garden":
        d.rounded_rectangle((960-half,cy-48,960+half,cy+61),51,fill="#548e64")
    d.rounded_rectangle((960-half,cy-54,960+half,cy+52),51 if light else 14,fill=paper)
    block(d,(1000-half,cy-39,2*half-80,88),caption,ink if light else "#ffffff",43)
    return image



def ffmpeg_path():
    candidates = [os.environ.get("LESSON_FFMPEG"), shutil.which("ffmpeg"), str(Path.home() / ".codex/tools/web-video/bin/ffmpeg.exe")]
    for path in candidates:
        if path and Path(path).is_file():
            return path
    raise RuntimeError("FFmpeg is required. Set LESSON_FFMPEG or install ffmpeg.")


def report_progress(stage,done=0,total=1,**details):
    if __name__=="__main__":
        print(json.dumps(dict(stage=stage,done=done,total=total,**details)),flush=True)


def encode_frames(frames,output,fps,progress=None):
    command = [ffmpeg_path(),"-nostdin","-hide_banner","-loglevel","error","-n",
               "-f","rawvideo","-pixel_format","rgb24","-video_size",f"{W}x{H}",
               "-framerate",str(fps),"-i","pipe:0","-an","-c:v","libx264",
               "-preset","veryfast","-crf","18","-pix_fmt","yuv420p",str(output)]
    with subprocess.Popen(command,stdin=subprocess.PIPE) as encoder:
        try:
            for number,image in enumerate(frames,1):
                encoder.stdin.write(image.tobytes())
                if progress and number%30==0:
                    progress(number)
            encoder.stdin.close()
            if encoder.wait(timeout=60):
                raise RuntimeError("Video encoding failed")
            return number
        except BaseException:
            encoder.kill()
            raise


def cache_file(directory,extension,signature):
    if directory is None:
        return None
    data = json.dumps(signature,ensure_ascii=False,sort_keys=True).encode("utf8")
    return directory/(hashlib.sha256(data).hexdigest()+extension)


def remember(source,destination):
    if destination is not None:
        pending = destination.with_suffix(destination.suffix+"."+uuid.uuid4().hex)
        try:
            shutil.copyfile(source,pending)
            pending.replace(destination)
        finally:
            pending.unlink(missing_ok=True)


def verify_movie(output,expected_seconds,expected_frames):
    ffmpeg = Path(ffmpeg_path())
    probe = ffmpeg.with_name("ffprobe"+ffmpeg.suffix)
    if not probe.is_file():
        probe = shutil.which("ffprobe")
    if not probe:
        raise RuntimeError("FFprobe is required to validate the MP4")
    result = subprocess.run([str(probe),"-v","error","-show_streams","-of","json",str(output)],
                            check=True,capture_output=True,timeout=30)
    streams = json.loads(result.stdout)["streams"]
    video = next((stream for stream in streams if stream["codec_type"]=="video"),{})
    audio = next((stream for stream in streams if stream["codec_type"]=="audio"),{})
    if (video.get("width"),video.get("height"),video.get("codec_name"))!=(W,H,"h264") or audio.get("codec_name")!="aac":
        raise RuntimeError("Export is missing the expected picture or audio")
    if any(abs(float(stream.get("duration",0))-expected_seconds)>.12 for stream in (video,audio)):
        raise RuntimeError("Export audio and picture durations are inconsistent")
    if int(video.get("nb_frames",expected_frames))!=expected_frames:
        raise RuntimeError("Output frame count does not match timeline")
    subprocess.run([str(ffmpeg),"-nostdin","-v","error","-xerror","-i",str(output),
                    "-map","0:v:0","-map","0:a:0","-f","null","-"],check=True,timeout=180)



def lesson_warnings(data):
    warnings = []
    for index,slide in enumerate(data["slides"]):
        page = index+1
        plan = slide.get("plan") or {}
        scene = plan.get("diagram")
        direction = slide.get("direction","")
        visual = slide["visual"]
        if data.get("_words") and not any(words for (page_index,_),words in data["_words"].items() if page_index==index):
            warnings.append(f"第 {page} 页没有词级时间，已按字数估算，请检查同步。")
        if data.get("canvas"):
            layers=canvas_layers(data,index)
            for i,l in enumerate(layers):
                if l["field"]=="rect" or (l["field"]=="image" and not slide.get("image")):
                    continue
                if l["field"] not in ("logo","image","artwork") and l["color"].lower()==data.get("theme",{}).get("bg","").lower():
                    warnings.append(f"第 {page} 页第 {i+1} 层与背景同色，请检查可读性。")
                for other in layers[i+1:]:
                    if other["field"]=="image" and not slide.get("image"):
                        continue
                    overlap=1
                    for axis,size in (("x","w"),("y","h")):
                        overlap*=max(0,min(l[axis]+l[size],other[axis]+other[size])-max(l[axis],other[axis]))
                    if overlap>l["w"]*l["h"]*.5 and max(l["start"],other["start"])<min(l["end"],other["end"]):
                        warnings.append(f"第 {page} 页第 {i+1} 层可能被遮挡。")
                        break
            fields={l["field"] for l in layers}
            if slide.get("image") and "image" not in fields:
                warnings.append(f"第 {page} 页有图片但版式没有图片框。")
            if fields <= {"rect","image","logo","number"} and not slide.get("image"):
                warnings.append(f"第 {page} 页没有正文内容，请检查字段绑定。")
            for l in layers:
                if l["field"].startswith("var:") and not canvas_content(slide,index,l):
                    warnings.append(f"第 {page} 页缺少字段 {l['field'][4:]}。")
        if len(visual)>105 and slide.get("appearance",{}).get("showVisual",True):
            warnings.append(f"第 {page} 页展示文字较长，请检查字号。")
        if re.search(r"高亮一[行列]|逐[行列]累加|镜头推近|动画指令",visual):
            warnings.append(f"第 {page} 页展示文案可能含有制作指令。")
        if not scene and not lesson_array(data,index) and re.search(
                r"相向而行|剪开再拼|经过隧道|移动到|分别移动",direction):
            warnings.append(f"第 {page} 页有动作要求，请检查分镜是否已呈现。")
        if scene:
            if re.search(r"放大|推近|局部特写",direction) and not any(
                    action["effect"]=="zoom" for action in scene["actions"]):
                warnings.append(f"第 {page} 页要求放大，分镜中缺少放大动作。")
            if re.search(r"高亮|圈出",direction) and not any(
                    action["effect"]=="highlight" for action in scene["actions"]):
                warnings.append(f"第 {page} 页要求高亮，分镜中缺少高亮动作。")
            positions = {group["id"]:[group["x"],group["y"],group.get("hidden",False)] for group in scene["groups"]}
            for action in scene["actions"]:
                position = positions[action["target"]]
                if action["effect"]=="move":
                    position[:2] = [action["x"],action["y"]]
                elif action["effect"] in ("hide","show"):
                    position[2] = action["effect"]=="hide"
            visible = [tuple(pos[:2]) for pos in positions.values() if not pos[2]]
            if len(set(visible))!=len(visible):
                warnings.append(f"第 {page} 页有多个对象停在同一位置，请检查遮挡。")
    return warnings[:25]


def prune_render_cache(directory):
    if directory is None:
        return
    entries = sorted((entry for entry in directory.iterdir() if entry.suffix in (".wav",".mkv")),
                     key=lambda entry:entry.stat().st_mtime,reverse=True)
    size = 0
    for entry in entries:
        size += entry.stat().st_size
        if size>512*1024*1024:
            entry.unlink(missing_ok=True)
            if entry.suffix==".wav":
                entry.with_suffix(".json").unlink(missing_ok=True)


async def synthesize(segments,root,voice,cache=None):
    import edge_tts
    limit = asyncio.Semaphore(2)

    completed = 0
    async def speak(index,text):
        nonlocal completed
        async with limit:
            wav_path = root/f"voice-{index}.wav"
            cached = cache_file(cache,".wav",["speech-v2",voice,"-8%",text])
            metadata = root/f"voice-{index}.json"
            cached_metadata = cached.with_suffix(".json") if cached else None
            if cached is not None and cached.is_file() and cached_metadata.is_file():
                shutil.copyfile(cached,wav_path)
                shutil.copyfile(cached_metadata,metadata)
                os.utime(cached,None)
                completed += 1
                report_progress("speech",completed,len(segments))
                return
            raw = root / f"voice-{index}.mp3"
            for attempt in range(3):
                try:
                    await edge_tts.Communicate(text,voice,rate="-8%",connect_timeout=12,
                                               receive_timeout=30,boundary="WordBoundary").save(str(raw),str(metadata))
                    break
                except Exception:
                    if attempt==2:
                        raise
                    await asyncio.sleep(1+attempt)
            await asyncio.to_thread(subprocess.run,[
                ffmpeg_path(),"-nostdin","-loglevel","error","-i",str(raw),
                "-ar","24000","-ac","1","-c:a","pcm_s16le",str(root/f"voice-{index}.wav")
            ],check=True,timeout=30)
            with wave.open(str(root/f"voice-{index}.wav"),"rb") as wav:
                if not wav.getnframes():
                    raise ValueError("Empty speech response")
            remember(wav_path,cached)
            remember(metadata,cached_metadata)
            completed += 1
            report_progress("speech",completed,len(segments))

    await asyncio.gather(*(speak(i,text) for i,(_,text) in enumerate(segments)))


def render(data, output):
    global PROJECT_FONT
    PROJECT_FONT = base64.b64decode(data["_font"]) if data.get("_font") else None
    font.cache_clear()
    data["_artwork"] = {}
    artwork_ids = {l["asset"] for layers in (data.get("canvas") or {}).get("pages",{}).values() for l in layers if l["field"]=="artwork"}
    for image_id,encoded in data.get("_images",{}).items():
        with Image.open(BytesIO(base64.b64decode(encoded))) as source:
            rgba=source.convert("RGBA")
            data["_artwork"][image_id] = rgba if image_id in artwork_ids else ImageOps.contain(rgba,(1250,330))
    segments = [(index, caption) for index, slide in enumerate(data["slides"]) for caption in caption_chunks(slide["script"])]
    if "clip" in data:
        segments = [(index,caption) for index,caption in segments if index==data["clip"]]
        data["introSeconds"] = 0
    if not segments:
        raise ValueError("The lesson has no narration text.")
    previous = None
    diagrams = []
    for slide in data["slides"]:
        diagram = array_diagram(slide,previous)
        diagrams.append(diagram)
        if diagram:
            previous = diagram
    data["_arrays"] = diagrams
    problem = planting_problem(data.get("source", ""))
    data["_animal_facts"] = animal_facts(data.get("source","")+" "+data.get("title",""))
    theme = data.get("theme",{})
    background = Image.new("RGB",(W,H),theme["bg"]) if data.get("canvas") and theme else background_for(data.get("style","board"),theme.get("bg","#ffffff"),theme.get("accent","#222222"))
    def still(scene):
        slide = data["slides"][scene]
        captions = caption_chunks(slide["script"])
        if data.get("canvas"):
            return fixed_frame(data,scene,captions[-1])
        cues = (slide.get("plan") or {}).get("cues",[])
        focus = cues[-1]["focus"] if cues else ""
        stage = tree_stage(slide,captions[-1],len(captions)>1)
        is_tree = layout_for(slide,problem)=="trees" and not (slide.get("plan") or {}).get("diagram")
        frame = render_frame(background,data,scene,captions[-1],1,1,problem,None if is_tree else stage,focus)
        if is_tree and slide.get("appearance",{}).get("showIllustrations",True):
            state = (0,263,0)
            for index in range(scene):
                state = tree_at_page_end(data,index,background,problem,state)
            state = tree_at_page_end(data,scene,background,problem,state,stop_before_last=True)
            style = data.get("style","board")
            ink,accent = theme.get("ink",COLORS["chalk"]),theme.get("accent",COLORS["highlight"])
            if style=="garden":
                ink,accent = "#103e44","#a7421c"
            if re.search("读题|读懂|题目",slide["title"]):
                stage = "line"
            animate_path(frame,problem,style,ink,accent,stage,1,0,state)
        return frame

    if "preview" in data:
        still(data["preview"]).resize((960,540),Image.Resampling.LANCZOS).save(output)
        return
    if "thumbnails" in data:
        indices = data["thumbnails"]
        strip = Image.new("RGB",(240,135*len(indices)))
        for index,scene in enumerate(indices):
            strip.paste(still(scene).resize((240,135),Image.Resampling.LANCZOS),(0,index*135))
        strip.save(output)
        return
    with tempfile.TemporaryDirectory(prefix="lesson-render-") as scratch:
        root = Path(scratch)
        cache = Path(data["_cacheDir"]) if data.get("_cacheDir") else None
        engine_version = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
        font_signature = hashlib.sha256(PROJECT_FONT).hexdigest() if PROJECT_FONT else None
        speech = list(speech_groups(segments,data["slides"]))
        report_progress("speech",0,len(speech))
        try:
            asyncio.run(synthesize([(scene,text) for scene,text,_ in speech],root,data.get("voice","zh-CN-XiaoxiaoNeural"),cache))
        except Exception:
            # Do not print provider URLs or send the script to another service.
            print("Edge TTS unavailable",file=sys.stderr)
            raise SystemExit(42)
        audio_path = root / "lesson.wav"
        fps = 30
        opening = 0 if data.get("audioOnly") else opening_frames(fps,data.get("introSeconds",.8))
        timing,data["_words"] = write_narration(root,audio_path,speech,fps,opening)
        if data.get("audioOnly"):
            shutil.copyfile(audio_path,output)
            return
        total = sum(timing)+opening_frames(fps,data.get("introSeconds",.8))
        report_progress("frames",0,total)
        parts = []
        reused = 0
        # Planting lessons carry physical animation state across slides.
        # Independent scenes can use previously encoded frame sequences.
        if cache is None or problem:
            movie = root/"complete.mkv"
            count = encode_frames(movie_frames(data,background,segments,timing,problem,fps),movie,fps,
                                  lambda n:report_progress("frames",n,total))
            if count!=total:
                raise RuntimeError("Unexpected frame count")
            parts.append(movie)
        else:
            done = 0
            intro = opening_frames(fps,data.get("introSeconds",.8))
            if intro:
                movie = root/"opening.mkv"
                encode_frames((background for _ in range(intro)),movie,fps)
                parts.append(movie)
                done += intro
            for scene,items in groupby(zip(segments,timing),key=lambda pair:pair[0][0]):
                scene_segments,scene_timing = zip(*items)
                scene_frames = sum(scene_timing)
                signature = [engine_version,data["title"],data.get("style"),data.get("theme"),data.get("motion"),data.get("canvas"),font_signature,
                             data.get("_animal_facts"),data["_arrays"][scene],scene,len(data["slides"]),
                             data["slides"][scene],scene_timing,[(offset,words) for (page,offset),words in data["_words"].items() if page==scene]]
                cached = cache_file(cache,".mkv",signature)
                movie = root/f"page-{scene}.mkv"
                if cached.is_file():
                    shutil.copyfile(cached,movie)
                    os.utime(cached,None)
                    reused += 1
                else:
                    scene_data = {**data,"introSeconds":0}
                    count = encode_frames(movie_frames(scene_data,background,scene_segments,scene_timing,None,fps),
                                          movie,fps,lambda n:report_progress("frames",done+n,total,page=scene+1))
                    if count!=scene_frames:
                        raise RuntimeError("Unexpected page frame count")
                    remember(movie,cached)
                parts.append(movie)
                done += scene_frames
                report_progress("frames",done,total,page=scene+1,reused=reused)
        report_progress("assemble",0,1,reused=reused)
        playlist = root/"frames.ffconcat"
        playlist.write_text("ffconcat version 1.0\n"+"".join(f"file {part.name}\n" for part in parts),encoding="ascii")
        subprocess.run([ffmpeg_path(),"-nostdin","-v","error","-n","-f","concat","-safe","1","-i",str(playlist),
                        "-i",str(audio_path),"-c:v","copy","-c:a","aac","-b:a","128k","-movflags","+faststart",
                        str(output)],check=True,timeout=120)
        report_progress("check",0,1,reused=reused)
        verify_movie(output,total/fps,total)
        prune_render_cache(cache)
        report_progress("check",1,1,reused=reused,quality={"checked":True,"warnings":lesson_warnings(data),"duration":round(total/fps,2),"frames":total,"timedWords":sum(len(v) for v in data["_words"].values())})


if __name__ == "__main__":
    try:
        render(json.load(sys.stdin), Path(sys.argv[1]))
    except LessonLayoutError:
        raise SystemExit(43)

