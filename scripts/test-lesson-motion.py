"""Smoke tests for the renderer. No speech engine or external API needed."""
from pathlib import Path
from runpy import run_path
import unittest

renderer = run_path(str(Path(__file__).with_name("render-lesson.py")))


class MotionTests(unittest.TestCase):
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
