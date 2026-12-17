"""Smoke tests for the renderer. No speech engine or external API needed."""
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory
import unittest
import wave

renderer = run_path(str(Path(__file__).with_name("render-lesson.py")))


class MotionTests(unittest.TestCase):
    def test_fixed_canvas_binding_and_timing(self):
        layer=dict(field="visual",x=80,y=80,w=600,h=100,size=32,color="#203040",font="bold",
                   align="left",start=0,end=100,enter="none",exit="none")
        slide={"visual":"影子变短","title":"光影","script":"观察影子","variables":{"地点":"操场"},
               "plan":{"cues":[{"at":"影子","focus":"影子"}]}}
        data={"slides":[slide],"canvas":{"pages":{"body":[layer]}},"theme":{"bg":"#ffffff","accent":"#ff0000"},
              "_words":{(0,0):[(0,0),(2,.5)]}}
        self.assertEqual(renderer["canvas_content"](slide,0,dict(field="var:地点")),"操场")
        frames=list(renderer["canvas_frames"](data,[(0,"观察影子")],[10],10))
        self.assertEqual(frames[0].tobytes(),frames[4].tobytes())
        self.assertNotEqual(frames[4].tobytes(),frames[5].tobytes())
        self.assertEqual(frames[4].crop((0,880,1920,1080)).tobytes(),frames[5].crop((0,880,1920,1080)).tobytes())
        data["canvas"]["pages"]["cover"]=[dict(layer,x=20)]
        self.assertEqual(renderer["canvas_layers"](data,0)[0]["x"],20)
        data["canvas"]["pages"]["1"]=[dict(layer,x=30)]
        self.assertEqual(renderer["canvas_layers"](data,0)[0]["x"],30)

    def test_narration_stays_continuous_across_subtitles(self):
        script = "看看我们头顶上这片不断变化的云层，准备好以后再一起观察远处有没有新的云出现。\n接下来记录发现。"
        chunks = renderer["caption_chunks"](script)
        self.assertGreaterEqual(len(chunks),3)
        groups = list(renderer["speech_groups"]([(0,line) for line in chunks],[{"script":script}]))
        self.assertEqual([text for _,text,_ in groups],script.splitlines())
        with TemporaryDirectory() as folder:
            root = Path(folder)
            for index in range(2):
                with wave.open(str(root/f"voice-{index}.wav"),"wb") as output:
                    output.setparams((1,2,24000,0,"NONE","not compressed"))
                    output.writeframes(b"\x01\x00"*24000)
                (root/f"voice-{index}.json").write_text("",encoding="utf8")
            output = root/"combined.wav"
            timing,_ = renderer["write_narration"](root,output,groups,30,0)
            with wave.open(str(output),"rb") as audio:
                self.assertEqual(audio.getnframes(),sum(timing)*800)
                self.assertEqual(audio.readframes(24000),b"\x01\x00"*24000)

    def test_caption_boundaries_keep_quotes_and_decimals(self):
        text = '水的温度是20.5度。她说：“准备好了吗？”\n现在开始！'
        self.assertEqual(renderer["caption_chunks"](text),
                         ["水的温度是20.5度。", "她说：“准备好了吗？”", "现在开始！"])

    def test_caption_appears_without_transition_or_progress_marker(self):
        captions = ["看看天空。", "云慢慢飘开了。"]
        data = dict(style="grid", title="观察", introSeconds=0, slides=[
            dict(title="天空", visual="云层变化", script="".join(captions))
        ])
        bg = renderer["background_for"]("grid", "#ffffff", "#223344")
        frames = list(renderer["movie_frames"](data,bg,[(0,c) for c in captions],
                                               [12,12],None,30))
        box = (150,840,1770,1000)
        self.assertEqual(frames[0].crop(box), frames[11].crop(box))
        self.assertEqual(frames[12].crop(box), frames[23].crop(box))
        self.assertNotEqual(frames[11].crop(box), frames[12].crop(box))

    def test_clean_opening_and_delayed_ruler(self):
        captions = ["想一想。","步道全长一百四十四米。"]
        data = dict(style="garden", title="植树问题", slides=[
            dict(title="读懂题目", visual="步道长144米。", script="".join(captions))
        ])
        bg = renderer["background_for"]("garden", "#ffffff", "#223344")
        frames = renderer["movie_frames"](data,bg,[(0,c) for c in captions],[30,30],(144,12,12),30)
        for _ in range(24):
            self.assertEqual(next(frames),bg)
        for _ in range(30):
            image = next(frames)
            for box in [(160,330,1760,505),(800,506,1120,559)]:
                self.assertEqual(image.crop(box),bg.crop(box))
        self.assertNotEqual(next(frames).crop(box),bg.crop(box))

    def test_growing_trees_and_frame_count(self):
        captions = ["在起点种第一棵。", "种下第二棵。", "一直种到终点。"]
        data = dict(style="garden", title="植树问题", slides=[
            dict(title="画图", visual="相邻两棵树间隔12米。", script="".join(captions))
        ])
        bg = renderer["background_for"]("garden", "#ffffff", "#223344")
        frames = renderer["movie_frames"](data, bg, [(0,c) for c in captions],
                                          [30,30,90], (144,12,12), 30)
        first = set()
        middle = set()
        for i, image in enumerate(frames):
            # Check the trees themselves, excluding captions and the flying pointer.
            first.add(image.crop((226,635,300,747)).tobytes())
            middle.add(image.crop((926,635,998,747)).tobytes())
        self.assertEqual(i+1, 150+renderer["opening_frames"](30))
        self.assertGreater(len(first), 10)
        self.assertGreater(len(middle), 5)

    def test_array_keeps_geometry_when_counting_direction_changes(self):
        infer = renderer["array_diagram"]
        rows = {"title":"横着数","visual":"苹果排成三排，每排四个。"}
        across = infer(rows)
        self.assertEqual(across,(3,4,False,"apple"))
        columns = {"title":"竖着数","visual":"换个方向数同一组苹果。"}
        self.assertEqual(infer(columns,across),(3,4,True,"apple"))
        unrelated = {"title":"总结","visual":"交换两个因数，积不变。"}
        self.assertIsNone(infer(unrelated,across))
        other = {"title":"磁铁阵列","visual":"每行2块，一共5行。"}
        self.assertEqual(infer(other),(5,2,False,"magnet"))

    def test_formula_transition(self):
        data = dict(style="grid", title="间隔", theme=dict(ink="#173756",accent="#ae3e22"),
                    slides=[dict(title="计算", visual="144 ÷ 12 = 12", script="算出间隔。")])
        bg = renderer["background_for"]("grid", "#fffdf4", "#ae3e22")
        frames = renderer["movie_frames"](data, bg, [(0,"算出间隔。")], [90], None, 30)
        result = {im.crop((840,600,1080,690)).tobytes() for i,im in enumerate(frames) if i>20+renderer["opening_frames"](30)}
        self.assertGreater(len(result), 6)


if __name__ == "__main__":
    unittest.main()
